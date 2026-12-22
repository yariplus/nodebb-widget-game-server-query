'use strict'

// Queries one game server with GameDig 5, and corrects what GameDig gets wrong
// or leaves out. This changes GameDig's protocol classes for the server that is
// queried, so it only runs in the query process (lib/query-process.js).

const dns = require('dns')
const { isIP } = require('net')
const { findGameId, needsLogin, toPort, queryOptions, shapeResult } = require('./servers')

const MINECRAFT_PORT = 25565

// GameDig finds these in a list that has either the host name or the IP address
// of each server, and only compares it with one of the two.
const LISTED_BY_HOST = ['altvmp', 'minetest', 'ragemp']

// GameDig fills the player list for these, but not the number of players.
const COUNT_FROM_PLAYERS = ['eldewrito', 'mumble', 'tribes1']

const UNKNOWN = '?'

const toCount = (value) => {
  const count = parseInt(value, 10)
  return count >= 0 ? count : UNKNOWN
}

// Adds to a protocol's run(), which makes one attempt at a query. Returns an
// object that gets the port to connect to, if the server reports one.
const watchProtocol = (protocol, maxTries) => {
  const { run } = protocol.prototype
  const reported = {}
  const tries = new Map()

  protocol.prototype.run = async function (state) {
    const { port } = this.options
    tries.set(port, (tries.get(port) || 0) + 1)

    try {
      await run.call(this, state)
    } catch (err) {
      // Some servers answer only the first of several requests, for example
      // because the port for the others is closed. They are online, so after
      // the last try show what there is.
      if (!state.maxplayers || tries.get(port) < maxTries) throw err
      state.numplayers ||= state.raw.numplayers
    }

    reported.port = state.gamePort
  }

  return reported
}

// Returns the text of a Minecraft chat component, which can be a string, an
// object or a list of those.
const plainText = (part) => {
  if (Array.isArray(part)) return part.map(plainText).join('')
  if (part && typeof part === 'object') return plainText(part.text) + plainText(part.extra)
  return part === undefined || part === null ? '' : String(part)
}

const fixMinecraftStatus = ({ minecraftvanilla }) => {
  const { run, tcpSend } = minecraftvanilla.prototype

  // GameDig counts the bytes of the length itself as part of the status, so it
  // doesn't wait for the last few if those come in a packet of their own.
  minecraftvanilla.prototype.tcpSend = function (socket, buffer, ondata) {
    return tcpSend.call(this, socket, buffer, (data) => {
      const status = ondata(data)
      return status && status.length < this.reader(data).varint() ? undefined : status
    })
  }

  minecraftvanilla.prototype.run = async function (state) {
    const empty = state.raw
    try {
      await run.call(this, state)
    } catch (err) {
      // Servers can hide their player counts by leaving them out. GameDig fails
      // on that, but it has read the status by then.
      if (state.raw === empty || !state.raw || typeof state.raw !== 'object') throw err
    }
    // GameDig skips parts of the name that are plain strings or lists.
    state.name = plainText(state.raw.description)
  }
}

const fixMinecraftResult = (state, type) => {
  const { vanilla, gamespy, bedrock } = state.raw

  // GameDig prefers what the other two say, but players see the status (vanilla)
  // in the game. GameSpy also garbles special characters in the name. Only
  // Bedrock Edition has its own status.
  if (!vanilla || (bedrock && type === 'mbe')) return

  if (vanilla.name) state.name = vanilla.name.replace(/\u00A7./g, '').replace(/\s+/g, ' ')

  if (vanilla.raw.players) {
    state.numplayers = vanilla.numplayers
    state.maxplayers = vanilla.maxplayers
  } else if (!gamespy && !bedrock) {
    // The game shows "???" for hidden counts.
    state.numplayers = state.maxplayers = UNKNOWN
  }
}

// The port of a Minecraft server that was found on the query port.
const minecraftPort = ({ queryPort, raw: { vanilla, gamespy, bedrock } }) => {
  if (vanilla || bedrock) return queryPort
  return gamespy && gamespy.raw.hostport
}

// ServerQuery escapes these. GameDig only replaces \s and \/.
const TEAMSPEAK_ESCAPES = { '\\': '\\', p: '|', a: '', b: '', f: '', n: ' ', r: ' ', t: ' ', v: ' ' }
const unescapeTeamspeak = text => String(text).replace(/\\([\\pabfnrtv])/g, (match, char) => TEAMSPEAK_ESCAPES[char])

const fixTeamspeak3 = (state) => {
  state.name = unescapeTeamspeak(state.name)
  for (const player of state.players) player.name = unescapeTeamspeak(player.name)
  // The query itself is one of the clients that the server counts.
  const { virtualserver_clientsonline: all, virtualserver_queryclientsonline: queries } = state.raw
  state.numplayers = state.players.length || Math.max(0, all - queries)
}

const fixResult = (state, type, protocol) => {
  if (protocol === 'minecraft') fixMinecraftResult(state, type)
  if (protocol === 'teamspeak3') fixTeamspeak3(state)
  if (protocol === 'teamspeak2') state.maxplayers = state.raw.server_maxusers
  if (protocol === 'fivem') state.name = String(state.name).replace(/\^\d/g, '')
  // GameDig adds a player without a name for every character in the list.
  if (protocol === 'kspdmp') {
    state.players = state.players.filter(player => player.name)
    state.numplayers = state.players.length
  }
  if (COUNT_FROM_PLAYERS.includes(protocol)) state.numplayers ||= state.players.length

  // These need a second request, which GameDig ignores if it fails.
  if (protocol === 'satisfactory' && !state.raw.http) state.numplayers = state.maxplayers = UNKNOWN

  // A limit of 0 means that there is none, or that GameDig didn't get it.
  state.numplayers = toCount(state.numplayers)
  state.maxplayers = toCount(state.maxplayers) || UNKNOWN
  if (state.version === 'undefined' || state.version === 'null') state.version = ''
}

// Finds the server that a Minecraft host's SRV record points to. Returns null
// if there is no usable record.
const findMinecraftServer = async (host) => {
  try {
    const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 2 })
    const records = await resolver.resolveSrv(`_minecraft._tcp.${host}`)
    const [record] = records.sort((a, b) => a.priority - b.priority || b.weight - a.weight)
    const { address } = await dns.promises.lookup(record.name)
    return { address, port: record.port }
  } catch {
    return null
  }
}

const findAddress = host => dns.promises.lookup(host).then(found => found.address, () => null)

// Sets the address of a Minecraft server the way the game itself finds it.
// GameDig 5 looks up the SRV record too, but it ignores the port in it, and it
// also uses the record when a port was given and for Bedrock Edition, which
// doesn't have SRV records. Returns true if the SRV record was used.
const resolveMinecraft = async (server, type, options) => {
  if (isIP(server.host)) return false

  // Like the game, treat the default port as no port.
  const port = toPort(server.port)
  if (type === 'minecraft' && (!port || port === MINECRAFT_PORT)) {
    const target = await findMinecraftServer(server.host)
    if (target) {
      options.address = target.address
      if (!toPort(server.port_query)) options.port = target.port
      options.givenPortOnly = true
      return true
    }
  }

  // If this fails, GameDig tries to find the address itself.
  const address = await findAddress(server.host)
  if (address) options.address = address
  return false
}

const runQuery = async (GameDig, options, protocol) => {
  try {
    return await GameDig.query(options)
  } catch (err) {
    if (!LISTED_BY_HOST.includes(protocol) || isIP(options.host)) throw err
    // Look for the other one of the two.
    const address = await findAddress(options.host)
    if (!address) throw err
    return GameDig.query({ ...options, host: address, address: options.host })
  }
}

// Returns the error to show in the widget. GameDig's own message only says how
// many attempts failed.
const explain = (err, options, game) => {
  const hasPort = options.port || game.options.port_query
  return new Error(hasPort ? '[[game-server-query:no-answer]]' : '[[game-server-query:needs-port]]', { cause: err })
}

// Returns why a query failed, for the log. GameDig puts the error of each
// attempt in the stack of the one it throws.
const describe = (err) => {
  if (!err.cause) return err.message
  const reasons = [...String(err.cause.stack).matchAll(/^\w*Error: (.+)$/gm)].map(match => match[1])
  return [...new Set(reasons)].join('; ') || err.cause.message
}

// Queries a server and returns the result to store. gamedig is GameDig's ES
// module.
const queryGame = async (server, { GameDig, games, protocols }) => {
  const type = findGameId(games, server.type)
  if (!type) throw new Error('[[game-server-query:unknown-game]]')

  const game = games[type]
  if (needsLogin(game)) throw new Error('[[game-server-query:needs-login]]')

  const { protocol } = game.options
  const isMinecraft = protocol === 'minecraft'
  const options = queryOptions({ ...server, type }, game)
  const reported = watchProtocol(protocols[protocol], options.maxRetries)
  if (isMinecraft) fixMinecraftStatus(protocols)
  const usedSrv = isMinecraft && await resolveMinecraft(server, type, options)

  let state
  try {
    state = await runQuery(GameDig, options, protocol)
  } catch (err) {
    throw explain(err, options, game)
  }

  fixResult(state, type, protocol)
  if (isMinecraft) reported.port = minecraftPort(state)
  // Players need only the host name then. The port in the record is for the
  // server it points to.
  if (usedSrv) state.connect = server.host
  return shapeResult(server, state, game, Date.now(), reported.port)
}

module.exports = { queryGame, describe, plainText }
