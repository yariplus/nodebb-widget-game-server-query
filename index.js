// nodebb-widget-game-server-query
// index.js

const { fork } = require('child_process')
const benchpress = require.main.require('benchpressjs')
const db = require.main.require('./src/database')
const widgetAdmin = require.main.require('./src/widgets/admin')
const { games: gameList } = require('gamedig')

let app, interval, child, games = ''

let lastQuery = 0

const queryServers = async () => {
  lastQuery = Date.now()

  try {
    let servers = [], keys = []

    // Get all widgets.
    let areas = await widgetAdmin.getAreas()
    areas = areas.filter(area => area.name !== 'Draft Zone')

    // Filter to gsq widgets.
    const widgets = areas.reduce((widgets, area) => widgets.concat(
      area.data.filter(widget => widget.widget === 'gsq')
        .filter(widget => widget.data.type && widget.data.host)
        .map(widget => {
          const { type, host, port, port_query } = widget.data

          let server = { type, host }

          // Optional port inputs.
          if (port) server.port = port
          if (port_query) server.port_query = port_query

          server.key = `${type}${host.replace(/[.:]/g, '')}${port||''}${port_query||''}`

          return server
        })
    ), [])

    // Ignore widgets with the same server settings.
    widgets.forEach(widget => {
      if (keys.indexOf(widget.key) === -1) {
        keys = keys.concat(widget.key)
        servers = servers.concat(widget)
      }
    })

    if (servers.length && child && child.connected) child.send(servers)
  } catch (err) {
    console.error('[game-server-query] Could not query servers', err)
  }
}

exports.load = async (data) => {
  app = data.app

  games = ''
  for (const [id, data] of Object.entries(gameList)) {
    let game = `<option value="${id}">${data.name} (${data.options.protocol})</option>`
    games = `${games}${game}`
  }

  // Clear any previous query interval.
  if (interval) clearInterval(interval)

  // Start child process.
  if (!child) {
    child = fork(`${__dirname}/query.js`)

    // Get status messages from child.
    child.on('message', data => {
      if (Object.keys(data).length) db.setObject('gsq', data)
    })
  }

  // Query all hosts every 60 seconds.
  // TODO: Configurable timeout per widget.
  interval = setInterval(queryServers, 60000)
  queryServers()
}

exports.getWidgets = (widgets, next) => {
  app.render('gsqwidgetedit', {games}, (err, content) => {
    if (err) {
      console.log(err)
      return next(null, widgets)
    }

    widgets.push({
      widget: 'gsq',
      name: 'Game Server Query',
      description: 'Queries a game server.',
      content
    })

    next(null, widgets)
  })
}

exports.renderWidget = async (widget) => {
  let { type, host, port, port_query, template } = widget.data
  let state

  if (!type || !host) {
    // No host configured for this widget instance, treat it as offline.
    state = { name: 'Offline', message: 'No host information configured for this widget.' }
  } else {
    host = host.replace(/[.:]/g, '')

    const field = `${type}${host}${port||''}${port_query||''}`

    // Each field is the stringified last query result.
    state = await db.getObjectField('gsq', field)

    if (!state) {
      // A new widget has no result yet. Ask for a query now instead of
      // waiting for the next interval, at most once every five seconds.
      if (Date.now() - lastQuery > 5000) queryServers()

      state = { name: 'Offline', message: 'Waiting for the first query.' }
    } else {
      try {
        state = JSON.parse(state)
      } catch (error) {
        state = { name: 'Error', message: 'Could not read the last query result.' }
      }
    }
  }

  if (state.name == 'Error' || state.name == 'Offline') {
    state.error = true
  }

  // The whole result as JSON text. Print it with {data}, which escapes it.
  state.data = JSON.stringify(state, null, 4)

  if (template) {
    widget.html = await benchpress.compileRender(template, state)
  } else {
    widget.html = await app.renderAsync('gsqwidget', state)
  }

  return widget
}
