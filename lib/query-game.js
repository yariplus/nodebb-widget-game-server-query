'use strict'

// Queries one game server with GameDig 5, and corrects what GameDig gets wrong
// or leaves out. This changes GameDig's protocol classes for the server that is
// queried, so it only runs in the query process (lib/query-process.js).

const { isUtf8 } = require('buffer')
const dns = require('dns')
const { isIP } = require('net')
const {
  MORE_OFFSETS, OLD_QUERY_PORTS, fixGames, findGameId, getUnsupported, isListed, toPort, queryOptions, cut, shapeResult,
} = require('./servers')

const MINECRAFT_PORT = 25565

// GameDig finds these in a list that has either the host name or the IP address
// of each server, and only compares it with one of the two.
const LISTED_BY_HOST = ['minetest', 'ragemp', 'vintagestory']

// GameDig fills the player list for these, but not the number of players.
const COUNT_FROM_PLAYERS = ['eldewrito', 'mumble', 'starsiege', 'tribes1']

// The default query port of these stays the same on another game port. GameDig has it
// as an offset.
const FIXED_QUERY_PORT = ['dayz', 'terraria', 'ut3']

const UNKNOWN = '?'

const toCount = (value) => {
  const count = parseInt(value, 10)
  return count >= 0 ? count : UNKNOWN
}

// Adds to a protocol's run(), which makes one attempt at a query. Returns an
// object that gets the port to connect to, if the server reports one, and whether
// the time was measured.
const watchProtocol = (protocols, name, maxTries) => {
  const { prototype } = protocols[name]
  const { run } = prototype
  const reported = {}
  const tries = new Map()

  prototype.run = async function (state) {
    const { port } = this.options
    tries.set(port, (tries.get(port) || 0) + 1)

    // GameDig starts with 0, which looks the same as an empty server. (For
    // Minecraft it skips a count of 0.)
    if (name !== 'minecraft') state.numplayers = undefined

    // For Minecraft, GameDig measures the time but leaves this out when it is 0.
    reported.ping = name === 'minecraft'
    const { registerRtt } = this
    this.registerRtt = (time) => {
      reported.ping = true
      registerRtt.call(this, time)
    }

    try {
      await run.call(this, state)
    } catch (err) {
      // Some servers answer only the first of several requests, for example
      // because the port for the others is closed. They are online, so after
      // the last try show what there is.
      if (!state.maxplayers || tries.get(port) < maxTries) throw err
      state.numplayers ??= state.raw.numplayers
    }

    reported.port = state.gamePort
  }

  return reported
}

// Puts IPv6 addresses in brackets in the URLs of web requests, which GameDig doesn't.
const fixUrls = ({ valve }) => {
  const core = Object.getPrototypeOf(valve.prototype)
  const { request } = core
  core.request = function (params) {
    let { url } = params
    for (const address of [this.options.address, this.options.host]) {
      if (isIP(address) === 6) url = String(url).replace(`//${address}:`, `//[${address}]:`)
    }
    return request.call(this, { ...params, url })
  }
}

// Corrects how servers are looked up in public lists. Some host names in them have
// capitals, so they are compared in lower case.
const fixLists = ({ minetest, ragemp, vintagestorymaster }) => {
  // Calls `fix` with the reply to every request of a protocol.
  const fixReply = ({ prototype }, fix, options) => {
    const { request } = prototype
    prototype.request = async function (params) {
      const reply = await request.call(this, { ...params, ...options })
      fix(reply || {})
      return reply
    }
  }
  const lowerCase = (servers, key) => {
    for (const server of servers || []) server[key] = String(server[key]).toLowerCase()
  }

  fixReply(minetest, ({ list }) => lowerCase(list, 'address'))
  fixReply(ragemp, (reply) => {
    lowerCase(reply, 'id')
    for (const { servers } of reply) lowerCase(servers, 'id')
  })
  // This list refuses requests from got, the library that GameDig uses.
  fixReply(vintagestorymaster, ({ data }) => lowerCase(data, 'serverIP'), {
    headers: { 'user-agent': 'nodebb-widget-game-server-query' },
  })
}

// Returns the text of a Minecraft chat component, which can be a string, an
// object or a list of those.
const plainText = (part) => {
  if (Array.isArray(part)) return part.map(plainText).join('')
  if (part && typeof part === 'object') return plainText(part.text) + plainText(part.extra)
  return part === undefined || part === null ? '' : String(part)
}

const fixMinecraftStatus = ({ minecraftvanilla, gamespy3 }) => {
  // GameDig reads what the query port sends (GameSpy) as UTF-8, but Java Edition and
  // its proxies send Latin-1.
  const { reader } = gamespy3.prototype
  gamespy3.prototype.reader = function (buffer) {
    this.options.encoding = isUtf8(buffer) ? 'utf8' : 'latin1'
    return reader.call(this, buffer)
  }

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

const withoutColors = text => String(text).replace(/\u00A7./g, '')

const fixMinecraftResult = (state, type) => {
  const { vanilla, gamespy, bedrock } = state.raw

  // GameDig removes the colors only from the name of the server. For Bedrock Edition,
  // the map is the second line of the name.
  for (const player of state.players) player.name = withoutColors(player.name)
  if (gamespy) {
    state.map ||= gamespy.raw.map
    state.version ||= gamespy.raw.version
  }
  if (state.map) state.map = withoutColors(state.map)

  // GameDig prefers what the other two say, but players see the status (vanilla)
  // in the game. GameSpy also garbles special characters in the name. Only
  // Bedrock Edition has its own status.
  if (!vanilla || (bedrock && type === 'mbe')) return

  if (vanilla.raw.version) state.version = withoutColors(vanilla.raw.version.name)
  if (vanilla.name) state.name = withoutColors(vanilla.name).replace(/\s+/g, ' ')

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
  state.numplayers = state.players.length || Math.max(0, all - (queries || 0))
}

const fixQuake = ({ armagetron, quake3, xonotic }) => {
  // GameDig reads the text of games based on Quake 3 as Latin-1, but newer ones
  // send UTF-8.
  const { reader } = quake3.prototype
  quake3.prototype.reader = function (buffer) {
    this.encoding = isUtf8(buffer) ? 'utf8' : 'latin1'
    return reader.call(this, buffer)
  }

  // A color can also be like ^xF80, where GameDig removes only the ^x.
  xonotic.prototype.stripColors = text => String(text)
    .replace(/\^(\^|\d|x[\da-f]{3})/gi, (match, code) => (code === '^' ? '^' : ''))

  // GameDig only removes these in lower case.
  armagetron.prototype.stripColorCodes = text => text.replace(/0x([\da-f]{6}|resett)/gi, '')
}

// In team games these servers send the number of the team before the name of a
// player. GameDig takes that for the name, and corrects it only for some players.
const fixXonotic = (state, { xonotic }) => {
  const all = [...state.players, ...state.bots]
  if (!all.some(player => player.raw.address)) return
  for (const player of all) player.name = xonotic.prototype.stripColors(player.raw.address || '')
}

// GameDig's own pattern for this is very slow on a long row of <<<<.
const fixMumble = ({ mumble }) => {
  mumble.prototype.cleanComment = text => (text ? String(text).replace(/<[^<>]*>/g, '') : text)
}

// Text can be anything in the games that send JSON.
const toText = value => (['string', 'number'].includes(typeof value) ? cut(String(value).trim()) : '')

// Returns whether the server needs a password. GameDig doesn't look for that, or has
// it the wrong way around, in some protocols.
const getPassword = ({ password, raw }, protocol) => {
  // The 2 in these is for spectators.
  if (['quake1', 'quake2', 'hexen2'].includes(protocol)) return raw.needpass & 1
  if (protocol === 'quake3') return raw.g_needpass ?? raw.pswrd
  if (protocol === 'teamspeak3') return raw.virtualserver_flag_password
  if (protocol === 'terraria') return raw.serverpassword
  if (protocol === 'unreal2') return raw.rules?.GamePassword
  if (protocol === 'ut3') return raw.password
  return password
}

const isTrue = value => value === true || ['1', 'true', 'yes'].includes(String(value).toLowerCase())

const fixResult = (state, type, protocol, protocols) => {
  if (protocol === 'minecraft') fixMinecraftResult(state, type)
  if (protocol === 'teamspeak3') fixTeamspeak3(state)
  if (protocol === 'teamspeak2') state.maxplayers = state.raw.server_maxusers
  if (protocol === 'xonotic') fixXonotic(state, protocols)
  if (['quake1', 'hexen2'].includes(protocol)) state.map = state.raw.map
  if (protocol === 'quake3') state.version ||= state.raw.shortversion
  if (protocol === 'fivem' || type === 'alienarena') {
    for (const named of [state, ...state.players]) named.name = String(named.name).replace(/\^\d/g, '')
  }
  // GameDig leaves these in the raw data.
  if (protocol === 'terraria') Object.assign(state, { map: state.raw.world, version: state.raw.serverversion })
  if (protocol === 'samp' || protocol === 'gtasao') state.map = state.raw.rules?.mapname
  // GameDig adds a player without a name for every character in the list.
  if (protocol === 'kspdmp') state.numplayers = state.players.filter(player => player.name).length
  // GameDig counts the list, but the server may have sent only a part of it.
  if (protocol === 'gamespy1' && state.raw.numplayers > state.numplayers) state.numplayers = state.raw.numplayers
  if (COUNT_FROM_PLAYERS.includes(protocol)) state.numplayers ??= state.players.length

  // A limit of 0 means that there is none, or that GameDig didn't get it.
  state.numplayers = toCount(state.numplayers)
  state.maxplayers = toCount(state.maxplayers) || UNKNOWN
  state.password = isTrue(getPassword(state, protocol))
  state.map = toText(state.map)
  state.version = toText(state.version)
  if (state.version === 'undefined' || state.version === 'null') state.version = ''

  // Many games leave out the names, or send an empty one for someone who is still
  // connecting. A list of those would only be blank lines.
  for (const list of ['players', 'bots']) {
    for (const player of state[list]) player.name = toText(player.name)
    state[list] = state[list].filter(player => player.name)
  }
}

// Finds the server that a Minecraft host's SRV record points to. Returns null
// if there is no usable record.
const findMinecraftServer = async (host) => {
  try {
    const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 2 })
    const records = await resolver.resolveSrv(`_minecraft._tcp.${host}`)
    const [record] = records.sort((a, b) => a.priority - b.priority || b.weight - a.weight)
    const { address } = await dns.promises.lookup(record.name)
    // A record can say that there is no server, with an empty name.
    return address ? { address, port: record.port } : null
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

// Returns the port on which a game usually answers queries, whatever its own port is.
const getUsualQueryPort = ({ options: { protocol, port, port_query, port_query_offset } }) => {
  if (port_query) return port_query
  if (FIXED_QUERY_PORT.includes(protocol)) return port + port_query_offset
  // For some games, like Icarus, the only port that GameDig has is the one for queries.
  return protocol === 'valve' && !port_query_offset ? port : null
}

// Queries a server. If that fails, tries what GameDig leaves out.
const runQuery = async (GameDig, server, game, options, reported) => {
  const { protocol, port: defaultPort } = game.options
  try {
    return await GameDig.query(options)
  } catch (err) {
    if (LISTED_BY_HOST.includes(protocol) && !isIP(server.host)) {
      // Look for the other one of the two.
      const address = await findAddress(server.host)
      if (address) return GameDig.query({ ...options, host: address, address: options.host })
    }
    if (isListed(game) || toPort(server.port_query)) throw err

    const queryPort = port => GameDig.query({ ...options, port, givenPortOnly: true }).catch(() => null)
    const ownPort = toPort(server.port)
    const port = ownPort || defaultPort

    // GameDig only tries the game's usual query port together with its default port.
    const usualPort = port !== defaultPort && getUsualQueryPort(game)
    const offsets = MORE_OFFSETS[options.type] || []
    for (const other of [...offsets.map(offset => port + offset), usualPort]) {
      // Another server of the same host can have this port, so check that the answer
      // is from the right one.
      const state = other && await queryPort(other)
      if (state && toPort(reported.port) === port) return state
    }

    for (const oldPort of (!ownPort && OLD_QUERY_PORTS[options.type]) || []) {
      const state = await queryPort(oldPort)
      if (state) return state
    }

    throw err
  }
}

// Returns the error to show in the widget. GameDig's own message only says how
// many attempts failed.
const explain = (cause, options, game) => {
  // Factorio's list answers with an error for a server that it doesn't have.
  const notFound = game.options.protocol === 'factorio' ? /code 404/ : /server not found/i
  let message = '[[game-server-query:no-answer]]'
  if (!options.port && !game.options.port_query) message = '[[game-server-query:needs-port]]'
  else if (isListed(game) && notFound.test(cause.stack)) message = '[[game-server-query:not-listed]]'
  return new Error(message, { cause })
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
  fixGames(games)
  const type = findGameId(games, server.type)
  if (!type) throw new Error('[[game-server-query:unknown-game]]')

  const game = games[type]
  const unsupported = getUnsupported(game)
  if (unsupported) throw new Error(unsupported)

  const { protocol } = game.options
  const isMinecraft = protocol === 'minecraft'
  const options = queryOptions({ ...server, type }, game)
  if (LISTED_BY_HOST.includes(protocol)) options.host = server.host.toLowerCase()
  const reported = watchProtocol(protocols, protocol, options.maxRetries)
  fixUrls(protocols)
  fixLists(protocols)
  fixQuake(protocols)
  fixMumble(protocols)
  if (isMinecraft) fixMinecraftStatus(protocols)
  const usedSrv = isMinecraft && await resolveMinecraft(server, type, options)

  let state
  try {
    state = await runQuery(GameDig, server, game, options, reported)
  } catch (err) {
    throw explain(err, options, game)
  }

  fixResult(state, type, protocol, protocols)
  if (!reported.ping) state.ping = UNKNOWN
  if (isMinecraft) reported.port = minecraftPort(state)
  // The server can report the port of the game, but players enter the one below it.
  if (type === 'unturned') reported.port = Math.min(toPort(reported.port) || state.queryPort, state.queryPort)
  // Players need only the host name then. The port in the record is for the
  // server it points to.
  if (usedSrv) state.connect = server.host
  return shapeResult(server, state, game, Date.now(), reported.port)
}

module.exports = { queryGame, describe, plainText }
