'use strict'

// Pure helpers for turning widget settings into GameDig queries and stored
// results. Nothing here touches NodeBB, so it can be unit tested on its own.

const crypto = require('crypto')

// Servers are queried this often.
const INTERVAL = 60 * 1000

// A result older than this is shown as offline: queries have stopped.
const STALE_AFTER = 5 * INTERVAL

const clean = value => (value === undefined || value === null ? '' : String(value).trim())

// A delimiter-safe key for one set of server settings. Hashed so it is a safe
// field name on every NodeBB database.
const serverKey = ({ type, host, port, port_query }) => crypto
  .createHash('sha1')
  .update(JSON.stringify([type, host.toLowerCase(), port, port_query]))
  .digest('hex')

// The server a widget points at, or null when it has no type or host.
const getServer = (data = {}) => {
  const server = {
    type: clean(data.type),
    host: clean(data.host),
    port: clean(data.port),
    port_query: clean(data.port_query),
  }

  if (!server.type || !server.host) return null

  server.key = serverKey(server)
  return server
}

// The unique servers used by a list of widget areas, drafts left out.
const getServers = (areas) => {
  const servers = new Map()

  for (const area of areas) {
    if (area.location === 'drafts' || !Array.isArray(area.data)) continue

    for (const widget of area.data) {
      if (!widget || widget.widget !== 'gsq') continue

      const server = getServer(widget.data)
      if (server && !servers.has(server.key)) servers.set(server.key, server)
    }
  }

  return [...servers.values()]
}

const toPort = value => {
  const port = parseInt(value, 10)
  return port > 0 && port < 65536 ? port : undefined
}

// GameDig options for a server. GameDig 5 has no query port option of its own:
// the port it is given is the one it queries. TeamSpeak 3 is the exception,
// where the port is the voice server and the query port is separate.
const queryOptions = (server, game) => {
  const options = { type: server.type, host: server.host }
  const port = toPort(server.port)
  const queryPort = toPort(server.port_query)
  const protocol = game && game.options && game.options.protocol

  if (port) options.port = port

  if (queryPort) {
    if (protocol === 'teamspeak3') {
      options.teamspeakQueryPort = queryPort
    } else {
      options.port = queryPort
      options.givenPortOnly = true
    }
  }

  return options
}

// Multi-line names (a Minecraft MOTD, for one) read as one line.
const cleanName = name => String(name || '').replace(/\s*[\r\n]+\s*/g, ' ').trim()

// The stored form of a successful query.
const shapeResult = (server, state, game, now) => {
  const result = { ...state, name: cleanName(state.name), queriedAt: now }

  // When the query went to the query port, show the game port to connect to.
  const port = toPort(server.port)
  const defaultPort = game && game.options && game.options.port
  if (port) {
    result.connect = `${server.host}:${port}`
  } else if (toPort(server.port_query) && defaultPort && game.options.protocol !== 'teamspeak3') {
    result.connect = `${server.host}:${defaultPort}`
  }

  return result
}

// The stored form of a failed query.
const shapeError = (err, now) => ({
  error: true,
  message: (err && err.message) || String(err),
  queriedAt: now,
})

// What a widget renders from a stored result.
const readState = (stored, now) => {
  let state
  try {
    state = JSON.parse(stored)
  } catch (err) {
    return { error: true, message: 'Could not read the last query result.' }
  }

  if (!state || typeof state !== 'object') {
    return { error: true, message: 'Could not read the last query result.' }
  }

  if (!state.queriedAt || now - state.queriedAt > STALE_AFTER) {
    return { ...state, error: true, stale: true, message: 'The last query result is out of date.' }
  }

  state.error = !!state.error
  return state
}

module.exports = {
  INTERVAL,
  STALE_AFTER,
  serverKey,
  getServer,
  getServers,
  queryOptions,
  cleanName,
  shapeResult,
  shapeError,
  readState,
}
