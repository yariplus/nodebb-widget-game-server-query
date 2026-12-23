'use strict'

// Helpers that turn widget settings into GameDig queries and stored results.
// They don't depend on NodeBB, so the tests can load them directly.

const crypto = require('crypto')
const { isIP } = require('net')

// How often servers are queried.
const INTERVAL = 60 * 1000

// If the last result is older than this, queries have probably stopped, so
// the server is shown as offline.
const STALE_AFTER = 5 * INTERVAL

// Stored results are read on every page that shows the widget, so a huge
// reply from a server gets trimmed down to this many bytes of JSON.
const MAX_RESULT_SIZE = 64 * 1024

// Nothing in a result is deeper than this. A template that prints {data} indents
// every level, so a small reply with thousands of them would become huge.
const MAX_DEPTH = 12

// Names and error messages longer than this are cut off.
const MAX_TEXT = 512

const clean = value => (value === undefined || value === null ? '' : String(value).trim())

// Builds a key from the server settings. It's hashed so it works as a field
// name on every database NodeBB supports.
const serverKey = ({ type, host, port, port_query }) => crypto
  .createHash('sha1')
  .update(JSON.stringify([type, host.toLowerCase(), port, port_query]))
  .digest('hex')

// Only allow a plain host name or IP address. Some GameDig protocols put the
// host straight into an HTTP URL, so a slash, port or user name in it would
// change where the request goes.
const isValidHost = (host) => {
  if (isIP(host)) return true
  return host.length <= 253 && /^[^\s/\\?#@:%[\]<>"'`]+$/u.test(host)
}

// Returns the server a widget points at, or null if it has no type or host.
// Hosts that aren't a plain host name or IP address are marked invalid.
const getServer = (data = {}) => {
  const server = {
    type: clean(data.type),
    host: clean(data.host),
    port: clean(data.port),
    port_query: clean(data.port_query),
  }

  if (!server.type || !server.host) return null
  if (!isValidHost(server.host)) server.invalid = true

  server.key = serverKey(server)
  return server
}

// Collects the servers used by widgets in the given areas, without duplicates
// and skipping drafts.
const getServers = (areas) => {
  const servers = new Map()

  for (const area of areas) {
    if (area.location === 'drafts' || !Array.isArray(area.data)) continue

    for (const widget of area.data) {
      if (!widget || widget.widget !== 'gsq') continue

      const server = getServer(widget.data)
      if (server && !server.invalid && !servers.has(server.key)) servers.set(server.key, server)
    }
  }

  return [...servers.values()]
}

// Ids that version 1.1 of this plugin offered and that GameDig 5 replaced
// without listing them as an old_id.
const OLD_IDS = {
  flashpoint: 'ofcwc',
  minecraftpe: 'mbe',
  minecraftping: 'minecraft',
  mumbleping: 'mumble',
  operationflashpoint: 'ofcwc',
}

// GameDig has these wrong (checked in December 2026).
const GAME_OPTIONS = {
  // Queries go to the web server of the game server.
  assettocorsa: { port: 9600, port_query: 8081 },
  // GameDig's port is the one of the query plugin.
  hytale: { port: 5520, port_query_offset: 3 },
  insurgencysandstorm: { port: 27102 },
  // Uses the same engine as Xonotic, which has its own kind of player list.
  nexuiz: { protocol: 'xonotic' },
  spaceengineers: { port: 27016 },
  // Queries go to the port in the server's settings, which is also the one that
  // players enter. The game itself uses the next one.
  unturned: { port_query_offset: [0, 1] },
  vrising: { port: 9876 },
}

// How far the usual query port is above the game's port, where GameDig doesn't have
// that. Other servers of the same host can be on these ports, so lib/query-game.js
// checks who answers.
const MORE_OFFSETS = {
  insurgencysandstorm: [29],
  // One above the port of the game or of RCON, whichever is higher. RCON is usually on
  // the one above the game's.
  rust: [2, 1],
}

// The ports that GameDig has instead of the ones above. A widget without a port can
// depend on them, but many other games use 27015 and 27016 too, so they come last.
const OLD_QUERY_PORTS = {
  assettocorsa: [9610],
  insurgencysandstorm: [27016, 27015],
  spaceengineers: [27015],
  vrising: [27016, 27030, 27015],
}

// Corrects GameDig's list of games. GameDig itself uses the same list.
const fixGames = (games) => {
  for (const [id, options] of Object.entries(GAME_OPTIONS)) {
    if (games[id]) Object.assign(games[id].options, options)
  }
}

// Returns the current GameDig id for a game type, or null if there is none.
// GameDig 5 renamed many games, and widgets saved with version 1.1 of this
// plugin still have the old ids (like tf2 for teamfortress2).
const findGameId = (games, type) => {
  if (Object.hasOwn(games, type)) return type
  if (Object.hasOwn(OLD_IDS, type) && Object.hasOwn(games, OLD_IDS[type])) return OLD_IDS[type]
  const renamed = Object.entries(games).find(([, game]) => game.extra && game.extra.old_id === type)
  return renamed ? renamed[0] : null
}

// Protocols that need a login, token or account id, which the widget has no
// fields for. Queries for them can never work, so their games aren't offered.
const LOGIN_PROTOCOLS = ['discord', 'farmingsimulator', 'hawakening', 'nadeo', 'palworld', 'scpsl']

// Protocols whose public list of servers is gone (checked in December 2026):
// alt:V has shut down, and Geneshift's list was removed. If GameDig finds these
// games in another way, take them out.
const GONE_PROTOCOLS = ['altvmp', 'geneshift']

// Returns why a game can't be queried, or null if it can.
const getUnsupported = ({ options: { protocol } }) => {
  if (LOGIN_PROTOCOLS.includes(protocol)) return '[[game-server-query:needs-login]]'
  if (GONE_PROTOCOLS.includes(protocol)) return '[[game-server-query:list-gone]]'
  return null
}

// Games that have no separate query port. GameDig finds most of these in a public
// list, by the port that players connect to.
const GAME_PORT_PROTOCOLS = [
  'asa', 'beammp', 'brokeprotocol', 'factorio', 'minetest', 'mumbleping', 'ragemp', 'renegadex',
  'renown', 'squad', 'theisleevrima', 'vintagestory',
]

const isListed = game => GAME_PORT_PROTOCOLS.includes(game.options.protocol)

const toPort = value => {
  const port = parseInt(value, 10)
  return port > 0 && port < 65536 ? port : undefined
}

// GameDig options for a server. GameDig 5 has no query port option of its own:
// the port it is given is the one it queries. TeamSpeak is the exception,
// where the port is the voice server and the query port is separate.
const queryOptions = (server, game) => {
  // Most games are queried over UDP. The second try is there so that a single
  // lost packet doesn't show the server as offline until the next query.
  const options = { type: server.type, host: server.host, maxRetries: 2 }
  const { protocol, port: defaultPort, port_query, port_query_offset } = game.options
  const queryPort = toPort(server.port_query)

  // Without a port GameDig tries fewer ports than with the default one.
  const port = toPort(server.port) || defaultPort
  if (port) options.port = port

  // There are no other ports to try then, and GameDig would try this one twice.
  if (port && !port_query && !port_query_offset) options.givenPortOnly = true

  if (isListed(game)) {
    options.givenPortOnly = true
    // Some of the lists are several megabytes. GameDig gives a download 2 seconds.
    if (protocol !== 'mumbleping') options.socketTimeout = 6000
  } else if (queryPort && (protocol === 'teamspeak2' || protocol === 'teamspeak3')) {
    options.teamspeakQueryPort = queryPort
  } else if (queryPort) {
    options.port = queryPort
    options.givenPortOnly = true
  }

  return options
}

// Cuts text off at MAX_TEXT, but not in the middle of an emoji.
const cut = text => text.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '')

// Join multi-line names (like a Minecraft MOTD) into a single line.
const cleanName = (name) => {
  const lines = String(name || '').split(/[\r\n]+/).map(line => line.trim())
  return cut(lines.filter(Boolean).join(' '))
}

// Copies a value without anything that is more than `levels` deep.
const limitDepth = (value, levels = MAX_DEPTH) => {
  if (!value || typeof value !== 'object') return value
  if (!levels) return null
  if (typeof value.toJSON === 'function') return value.toJSON()
  if (Array.isArray(value)) return Array.from(value, item => limitDepth(item, levels - 1))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, limitDepth(item, levels - 1)]))
}

const sizeOf = value => Buffer.byteLength(JSON.stringify(value))

// Trims a result down to MAX_RESULT_SIZE. The raw protocol data goes first,
// then players and bots from the end of their lists.
const limitSize = (full) => {
  const result = limitDepth(full)
  if (sizeOf(result) <= MAX_RESULT_SIZE) return result

  const limited = { ...result, truncated: true }
  delete limited.raw

  for (const list of ['players', 'bots']) {
    if (Array.isArray(limited[list])) {
      limited[list] = limited[list].map((entry) => {
        if (!entry || typeof entry !== 'object') return {}
        const rest = { ...entry }
        delete rest.raw
        if (typeof rest.name === 'string') rest.name = cut(rest.name)
        return rest
      })
    }
  }

  // Keep halving the lists (dropping from the end) until the result fits.
  while (sizeOf(limited) > MAX_RESULT_SIZE) {
    const list = ['players', 'bots']
      .filter(name => Array.isArray(limited[name]) && limited[name].length)
      .sort((a, b) => limited[b].length - limited[a].length)[0]
    if (!list) break
    limited[list] = limited[list].slice(0, Math.floor(limited[list].length / 2))
  }

  // If it's still too big, keep only what the default template needs.
  if (sizeOf(limited) > MAX_RESULT_SIZE) {
    const { name, connect, numplayers, maxplayers, queriedAt } = limited
    return { name, connect, numplayers, maxplayers, queriedAt, truncated: true }
  }

  return limited
}

const formatAddress = (host, port) => {
  const name = isIP(host) === 6 ? `[${host}]` : host
  return port ? `${name}:${port}` : name
}

// Returns the address players connect to. reportedPort is the port that the
// server says it is on, if it does.
const connectAddress = (server, state, game, reportedPort) => {
  const port = toPort(server.port)
  if (port) return formatAddress(server.host, port)

  // Only the port in GameDig's address is used. The rest can come from the server:
  // its own idea of its address, like 10.0.0.5, or any other text.
  const [, connectPort] = /:(\w+)$/.exec(String(state.connect)) || []
  if (!connectPort) return formatAddress(server.host)

  if (toPort(reportedPort)) return formatAddress(server.host, toPort(reportedPort))
  if (connectPort !== String(state.queryPort)) return formatAddress(server.host, toPort(connectPort))

  // The server didn't report a port, so GameDig returned the one it queried. That
  // is the wrong one for games that use a separate port for queries, so show the
  // game's default port for those.
  const { protocol, port: defaultPort, port_query, port_query_offset } = game.options
  const separate = port_query || port_query_offset || (protocol === 'minecraft' && toPort(server.port_query))
  return formatAddress(server.host, (separate && defaultPort) || toPort(state.queryPort))
}

// Builds the result we store after a successful query.
const shapeResult = (server, state, game, now, reportedPort) => limitSize({
  ...state,
  // Some games have no name for the server.
  name: cleanName(state.name) || server.host,
  connect: connectAddress(server, state, game, reportedPort),
  queriedAt: now,
})

// Builds the result we store after a failed query.
const shapeError = (err, now) => ({
  error: true,
  message: cut(String((err && err.message) || err)),
  queriedAt: now,
})

// Turns a stored result into the data the widget renders.
const readState = (stored, now) => {
  let state
  try {
    state = JSON.parse(stored)
  } catch {
    return { error: true, message: '[[game-server-query:unreadable]]' }
  }

  if (!state || typeof state !== 'object') {
    return { error: true, message: '[[game-server-query:unreadable]]' }
  }

  if (!state.queriedAt || now - state.queriedAt > STALE_AFTER) {
    return { error: true, stale: true, message: '[[game-server-query:stale]]', queriedAt: state.queriedAt }
  }

  state.error = !!state.error
  return state
}

module.exports = {
  INTERVAL,
  STALE_AFTER,
  MAX_RESULT_SIZE,
  MAX_DEPTH,
  MAX_TEXT,
  isValidHost,
  serverKey,
  getServer,
  getServers,
  MORE_OFFSETS,
  OLD_QUERY_PORTS,
  fixGames,
  findGameId,
  getUnsupported,
  isListed,
  toPort,
  queryOptions,
  cut,
  cleanName,
  limitSize,
  shapeResult,
  shapeError,
  readState,
}
