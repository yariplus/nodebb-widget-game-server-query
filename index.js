// nodebb-widget-game-server-query
// index.js

const { fork } = require('child_process')
const benchpress = require.main.require('benchpressjs')
const db = require.main.require('./src/database')
const widgetAdmin = require.main.require('./src/widgets/admin')
const { games: gameList } = require('gamedig')

let app, interval, child, games = ''

exports.load = (data) => new Promise(async (accept, reject) => {
  app = data.app

  for (const [id, data] of Object.entries(gameList)) {
    let game = `<option value="${id}">${data.name} (${data.options.protocol})</option>`
    games = `${games}${game}`
  }

  // Clear any previous query interval.
  if (interval) clearInterval(interval)

  // Start child process.
  if (!child) child = fork(`${__dirname}/query.js`)

  // Get status messages from child.
  child.on('message', data => db.setObject('gsq', data))

  const queryServers = async () => {
    let areas, widgets, servers = [], keys = []

    // Get all widgets.
    areas = await widgetAdmin.getAreas()
    areas = areas.filter(area => area.name !== 'Draft Zone')

    // Filter to gsq widgets.
    widgets = areas.reduce((widgets, area) => widgets.concat(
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

    if (servers) child.send(servers)
  }

  // Query all hosts every 15 seconds.
  // TODO: Configurable timeout per widget.
  interval = setInterval(queryServers, 60000)
  queryServers()

  accept()
})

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

exports.renderWidget = (widget) => new Promise(async (accept, reject) => {
  let { type, host, port, port_query, template } = widget.data
  let state, html

  if (!type || !host) {
    // No host configured for this widget instance, treat it as offline.
    state = { name: 'Offline', data: 'No host information configured for this widget.' }
  } else {
    host = host.replace(/[.:]/g, '')

    const field = `${type}${host}${port||''}${port_query||''}`

    // Each field is the stringified last query result.
    state = await db.getObjectField('gsq', field)

    if (!state) {
      // TODO
      widget.html = ''
      console.log(`No status for field: "${field}"`)
      return accept(widget)
    }

    // Parse the query state string and restringify in pretty print.
    try {
      state = JSON.parse(state)
    } catch (error) {
      state = {
        name: 'Error',
        data: '<pre>' + JSON.stringify(state, null, 4) + '</pre>'
      }
    }
  }

  if (!state) {
    state = {
      name: 'Error',
      data: 'No data'
    }
  }

  state.data = '<pre>' + JSON.stringify(state, null, 4) + '</pre>'
  if (state.name == 'Error' || state.name == 'Offline') {
    state.error = true
  }

  if (template) {
    html = await benchpress.compileRender(template, state)
  } else {
    html = await app.renderAsync('gsqwidget', state)
  }

  widget.html = html

  accept(widget)
})

