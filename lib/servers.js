'use strict'

// Pure helpers for turning widget settings into GameDig queries and stored
// results. Nothing here touches NodeBB, so it can be unit tested on its own.

const crypto = require('crypto')
const { isIP } = require('net')

// Servers are queried this often.
const INTERVAL = 60 * 1000

// A result older than this is shown as offline: queries have stopped.
const STALE_AFTER = 5 * INTERVAL

// A stored result is read and printed on every page with the widget, so a
// server that answers with a huge reply is cut down to this many bytes of JSON.
const MAX_RESULT_SIZE = 64 * 1024

// Longest name and error message kept.
const MAX_TEXT = 512

const clean = value => (value === undefined || value === null ? '' : String(value).trim())

// A delimiter-safe key for one set of server settings. Hashed so it is a safe
// field name on every NodeBB database.
const serverKey = ({ type, host, port, port_query }) => crypto
  .createHash('sha1')
  .update(JSON.stringify([type, host.toLowerCase(), port, port_query]))
  .digest('hex')

// A host name or an IP address, nothing else. Some GameDig protocols put the
// host straight into an HTTP URL, so a slash, a port or a user name would
// change where the request goes.
const isValidHost = (host) => {
  if (isIP(host)) return true
  return host.length <= 253 && /^[^\s/\\?#@:%[\]<>"'`]+$/u.test(host)
}

// The server a widget points at, or null when it has no type or host.
// A host that is not a plain host name or IP address is marked invalid.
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

// The unique servers used by a list of widget areas, drafts left out.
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
const cleanName = name => String(name || '').replace(/\s*[\r\n]+\s*/g, ' ').trim().slice(0, MAX_TEXT)

const sizeOf = value => Buffer.byteLength(JSON.stringify(value))

// Cut a result down to MAX_RESULT_SIZE: first the raw protocol data, then
// players and bots from the end of their lists.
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

  // Halve the lists until the result fits; they keep their first entries.
  while (sizeOf(limited) > MAX_RESULT_SIZE) {
    const list = ['players', 'bots']
      .filter(name => Array.isArray(limited[name]) && limited[name].length)
      .sort((a, b) => limited[b].length - limited[a].length)[0]
    if (!list) break
    limited[list] = limited[list].slice(0, Math.floor(limited[list].length / 2))
  }

  // Still too big: keep only what the default template and counts need.
  if (sizeOf(limited) > MAX_RESULT_SIZE) {
    const { name, connect, numplayers, maxplayers, queriedAt } = limited
    return { name, connect, numplayers, maxplayers, queriedAt, truncated: true }
  }

  return limited
}

// The stored form of a successful query.
const shapeResult = (server, state, game, now) => {
  const result = { ...state, name: cleanName(state && state.name), queriedAt: now }

  // When the query went to the query port, show the game port to connect to.
  const port = toPort(server.port)
  const defaultPort = game && game.options && game.options.port
  if (port) {
    result.connect = `${server.host}:${port}`
  } else if (toPort(server.port_query) && defaultPort && game.options.protocol !== 'teamspeak3') {
    result.connect = `${server.host}:${defaultPort}`
  }

  return limitSize(result)
}

// The stored form of a failed query.
const shapeError = (err, now) => ({
  error: true,
  message: String((err && err.message) || err).slice(0, MAX_TEXT),
  queriedAt: now,
})

// What a widget renders from a stored result.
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
  queryOptions,
  cleanName,
  limitSize,
  shapeResult,
  shapeError,
  readState,
}
