'use strict'

// nodebb-widget-game-server-query

const nconf = require.main.require('nconf')
const winston = require.main.require('winston')
const benchpress = require.main.require('benchpressjs')
const db = require.main.require('./src/database')
const widgetAdmin = require.main.require('./src/widgets/admin')
const { games: gameList } = require('gamedig')

const { INTERVAL, findGameId, getUnsupported, getServer, getServers, readState } = require('./lib/servers')
// Used through the module, so the tests can replace queryServer.
const query = require('./lib/query')
const english = require('./languages/en-GB/game-server-query.json')

// Results are stored as fields of this hash, keyed by the server settings.
const HASH = 'gsq'

const plugin = module.exports

let app
let interval
let games = []
let lastQuery = 0
let running = false

// Warnings that are already in the log. Their text can come from a game server,
// so there is a limit.
const warned = new Set()
const MAX_WARNINGS = 20

// Servers whose widget already started a query on its own since the last interval.
const requested = new Set()

// Queries a server in a child process (see lib/query.js) and returns the JSON to
// store.
const queryServer = async (server) => {
  const { result, failure, warning } = await query.queryServer(server)

  if (failure) winston.verbose(`[game-server-query] ${server.type} ${server.host}: ${translate(failure)}`)
  if (warning && !warned.has(warning) && warned.size < MAX_WARNINGS) {
    warned.add(warning)
    winston.warn(`[game-server-query] ${warning}`)
  }

  return result
}

// Queries every server that a widget uses, saves the results, and removes
// results for servers that no widget uses anymore.
const queryServers = async () => {
  if (running) return
  running = true
  lastQuery = Date.now()

  try {
    const servers = getServers(await widgetAdmin.getAreas())

    // Each result is saved right away, so a server that is slow to answer or
    // offline doesn't hold up the others.
    await query.eachLimit(servers, query.CONCURRENCY, async (server) => {
      await db.setObjectField(HASH, server.key, await queryServer(server))
    })

    const used = new Set(servers.map(server => server.key))
    const keys = await db.getObjectKeys(HASH)
    const unused = keys.filter(key => !used.has(key))
    if (unused.length) await db.deleteObjectFields(HASH, unused)
  } catch (err) {
    winston.error(`[game-server-query] Could not query servers: ${err.stack || err}`)
  } finally {
    running = false
  }
}

// Translates a message that is one of the plugin's own translation keys, with
// the strings NodeBB loaded for the visitor. Any other text is returned as is,
// so an error message from a query is never treated as a translation key.
const translate = (text, i18n) => {
  const match = /^\[\[game-server-query:([\w-]+)\]\]$/.exec(text)
  if (!match) return text
  const strings = (i18n && i18n['game-server-query']) || {}
  return strings[match[1]] || english[match[1]] || text
}

plugin.load = async (data) => {
  app = data.app

  // Benchpress escapes these names when it renders the form.
  games = Object.entries(gameList)
    .filter(([, game]) => !getUnsupported(game))
    .map(([id, game]) => ({ id, name: game.name, protocol: game.options.protocol }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))

  if (interval) clearInterval(interval)
  interval = null

  // Only one NodeBB process runs the queries. The others just read the results.
  if (nconf.get('runJobs')) {
    interval = setInterval(() => {
      requested.clear()
      queryServers()
    }, INTERVAL)
    queryServers()
  }
}

// Lists the game types that saved widgets use but the form doesn't offer.
// The form needs an option for each of them: without one the field is empty,
// and saving the widgets page would remove the type from the widget.
const getOldGames = async () => {
  const types = new Set()
  for (const area of await widgetAdmin.getAreas()) {
    for (const widget of Array.isArray(area.data) ? area.data : []) {
      const type = widget && widget.widget === 'gsq' && widget.data && widget.data.type
      if (type && typeof type === 'string' && !games.some(game => game.id === type)) types.add(type)
    }
  }

  return [...types].map((id) => {
    const current = findGameId(gameList, id)
    if (!current) return { id, name: id, unsupported: true }
    const { name, options } = gameList[current]
    if (getUnsupported(gameList[current])) return { id, name, unsupported: true }
    return { id, name, protocol: `${options.protocol}, ${id}` }
  })
}

plugin.getWidgets = async (widgets) => {
  try {
    const allGames = [...games, ...await getOldGames()]
      .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    // NodeBB uses the language of the admin pages for templates in admin/.
    const content = await app.renderAsync('admin/gsqwidgetedit', { games: allGames })

    widgets.push({
      widget: 'gsq',
      name: 'Game Server Query',
      description: 'Shows the status of a game server.',
      content,
    })
  } catch (err) {
    winston.error(`[game-server-query] Could not render the widget form: ${err.stack || err}`)
  }

  return widgets
}

plugin.renderWidget = async (widget) => {
  const template = String(widget.data.template || '')
  const server = getServer(widget.data)
  let state

  if (!server) {
    state = { error: true, message: '[[game-server-query:no-host]]' }
  } else if (server.invalid) {
    state = { error: true, message: '[[game-server-query:invalid-host]]' }
  } else {
    const stored = await db.getObjectField(HASH, server.key)

    if (stored) {
      state = readState(stored, Date.now())
    } else {
      // New widgets don't have a result yet, so start a query now rather than
      // waiting for the next interval (at most once every five seconds). Once is
      // enough: NodeBB also renders widgets that are left in an area the current
      // theme doesn't have, and those never get a result.
      if (nconf.get('runJobs') && !running && !requested.has(server.key) && Date.now() - lastQuery > 5000) {
        requested.add(server.key)
        queryServers()
      }

      state = { error: true, waiting: true, message: '[[game-server-query:waiting]]' }
    }
  }

  // Pass _i18n so custom templates can use {{tx(message)}} like NodeBB's own.
  const _i18n = widget.res && widget.res.locals && widget.res.locals._i18n

  // Templates saved with version 1.2.0 print {message} and {name} without tx,
  // and expect text in both when the server is offline.
  if (state.error) {
    state.message = translate(state.message, _i18n)
    state.name = state.name || translate('[[game-server-query:offline]]', _i18n)
  }

  // The full result as JSON, for templates that print {data} (which escapes it).
  if (template.includes('data')) state.data = JSON.stringify(state, null, 2)

  // The form in version 1.1 suggested {query.host} for the address.
  state.query = { host: server ? server.host : '' }

  // Without _i18n, NodeBB uses the language of the visitor's settings.
  if (_i18n) state._i18n = _i18n

  if (template.trim()) {
    // The form in version 1.1 suggested {players.length} for the player count.
    // Many games don't send the full list of players, so print the count instead.
    const source = template.replace(/(\{\{?\s*)players\.length(\s*\}\}?)/g, '$1numplayers$2')
    widget.html = await benchpress.compileRender(source, state)
  } else {
    widget.html = await app.renderAsync('gsqwidget', state)
  }

  return widget
}

// Exposed for the tests.
plugin._queryServers = queryServers
