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

// Returns the current GameDig id for a game type, or null if there is none.
// GameDig 5 renamed many games, and widgets saved with version 1.1 of this
// plugin still have the old ids (like tf2 for teamfortress2).
const findGameId = (games, type) => {
  if (Object.hasOwn(games, type)) return type
  const renamed = Object.entries(games).find(([, game]) => game.extra && game.extra.old_id === type)
  return renamed ? renamed[0] : null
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

// Join multi-line names (like a Minecraft MOTD) into a single line.
const cleanName = name => String(name || '').replace(/\s*[\r\n]+\s*/g, ' ').trim().slice(0, MAX_TEXT)

const sizeOf = value => Buffer.byteLength(JSON.stringify(value))

// Trims a result down to MAX_RESULT_SIZE. The raw protocol data goes first,
// then players and bots from the end of their lists.
const limitSize = (result) => {
  if (sizeOf(result) <= MAX_RESULT_SIZE) return result

  const limited = { ...result, truncated: true }
  delete limited.raw

  for (const list of ['players', 'bots']) {
    if (Array.isArray(limited[list])) {
      limited[list] = limited[list].map((entry) => {
        if (!entry || typeof entry !== 'object') return {}
        const rest = { ...entry }
        delete rest.raw
        if (typeof rest.name === 'string') rest.name = rest.name.slice(0, MAX_TEXT)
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

// Builds the result we store after a successful query.
const shapeResult = (server, state, game, now) => {
  const result = { ...state, name: cleanName(state && state.name), queriedAt: now }

  // If we queried the query port, show the game port for players to connect to.
  const port = toPort(server.port)
  const defaultPort = game && game.options && game.options.port
  if (port) {
    result.connect = `${server.host}:${port}`
  } else if (toPort(server.port_query) && defaultPort && game.options.protocol !== 'teamspeak3') {
    result.connect = `${server.host}:${defaultPort}`
  }

  return limitSize(result)
}

// Builds the result we store after a failed query.
const shapeError = (err, now) => ({
  error: true,
  message: String((err && err.message) || err).slice(0, MAX_TEXT),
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
    return { ...state, error: true, stale: true, message: '[[game-server-query:stale]]' }
  }

  state.error = !!state.error
  return state
}

module.exports = {
  INTERVAL,
  STALE_AFTER,
  MAX_RESULT_SIZE,
  MAX_TEXT,
  isValidHost,
  serverKey,
  getServer,
  getServers,
  findGameId,
  queryOptions,
  cleanName,
  limitSize,
  shapeResult,
  shapeError,
  readState,
}
