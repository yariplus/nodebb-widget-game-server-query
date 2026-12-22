'use strict'

// Queries one game server with GameDig. lib/query.js starts this file as a
// short-lived child process for each query; see there for why.

const dns = require('dns')
const { createRequire } = require('module')
const { isIP } = require('net')
const { pathToFileURL } = require('url')
const { findGameId, needsLogin, toPort, queryOptions, shapeResult, shapeError } = require('./servers')

const MINECRAFT_PORT = 25565

// GameDig can only send UDP over IPv4, so a host with both kinds of address has
// to be queried at its IPv4 one.
dns.setDefaultResultOrder('ipv4first')

// GameDig makes its HTTP requests with got, which follows redirects. A game
// server could answer with a redirect to send the forum's request to any other
// address, such as a service on the forum's own network, so redirects are
// turned off. This only changes got in this child process, not in NodeBB.
// Returns a warning if it could not be done.
const turnOffRedirects = async () => {
  let gotPath
  try {
    // Find got the same way GameDig does, so this is the copy it uses.
    gotPath = createRequire(require.resolve('gamedig')).resolve('got')
  } catch {
    // GameDig doesn't use got any more, so there is nothing to turn off.
    return null
  }

  const { Options } = await import(pathToFileURL(gotPath).href)
  Object.defineProperty(Options.prototype, 'followRedirect', {
    configurable: true,
    get: () => false,
    set () {},
  })

  if (new Options({ followRedirect: true }).followRedirect !== false) {
    return 'Could not turn off redirects for game server queries.'
  }
  return null
}

// Minecraft servers can hide their player counts by leaving them out of their
// status. GameDig fails on that and reports the server as offline, so ignore the
// error once it has read the status.
const allowHiddenPlayers = ({ minecraftvanilla }) => {
  const { run } = minecraftvanilla.prototype
  minecraftvanilla.prototype.run = async function (state) {
    const empty = state.raw
    try {
      await run.call(this, state)
    } catch (err) {
      if (state.raw === empty || !state.raw || typeof state.raw !== 'object') throw err
    }
  }
}

// GameDig reports 0 for counts that it didn't get. The game shows "???" for
// hidden ones.
const markHiddenPlayers = (state) => {
  const { vanilla, gamespy, bedrock } = state.raw
  if (vanilla && !vanilla.raw.players && !gamespy && !bedrock) state.numplayers = state.maxplayers = '?'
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
  const found = await dns.promises.lookup(server.host).catch(() => null)
  if (found) options.address = found.address
  return false
}

const run = async (server) => {
  let warning

  try {
    warning = await turnOffRedirects()
  } catch (err) {
    warning = `Could not turn off redirects for game server queries: ${err.message}`
  }

  try {
    const { GameDig, games, protocols } = await import('gamedig')
    const type = findGameId(games, server.type)
    if (!type) throw new Error(`Invalid game: ${server.type}`)

    const game = games[type]
    if (needsLogin(game)) throw new Error('[[game-server-query:needs-login]]')

    const isMinecraft = game.options.protocol === 'minecraft'
    const options = queryOptions({ ...server, type }, game)
    if (isMinecraft) allowHiddenPlayers(protocols)
    const usedSrv = isMinecraft && await resolveMinecraft(server, type, options)
    const state = await GameDig.query(options)
    if (isMinecraft) markHiddenPlayers(state)
    // Players need only the host name then. The port in the record is for the
    // server it points to.
    if (usedSrv) state.connect = server.host
    const result = shapeResult(server, state, game, Date.now())
    return { result: JSON.stringify(result), warning }
  } catch (err) {
    return {
      result: JSON.stringify(shapeError(err, Date.now())),
      failure: String((err && err.message) || err),
      warning,
    }
  }
}

// Nobody is waiting for the result anymore if NodeBB stops.
process.once('disconnect', () => process.exit(0))

// The server to query arrives as the first message. GameDig can leave sockets
// open, so the process exits as soon as the result is sent.
process.once('message', async (server) => {
  const message = await run(server)
  process.send(message, () => process.exit(0))
})
