'use strict'

// Runs real queries in child processes against fake servers on 127.0.0.1. Most
// of them are Eco servers, which are queried over plain HTTP.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const path = require('path')
const { queryServer, eachLimit } = require('../lib/query')
const { sourceServer, teamspeak2Server, minecraftServer } = require('./helpers/fake-servers')

const servers = []
const requests = { other: 0 }

const listen = handler => new Promise((resolve) => {
  const server = http.createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})

const json = (res, body) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const eco = (name, names = ['a', 'b']) => ({
  Info: { Description: name, OnlinePlayers: names.length, TotalPlayers: 10, OnlinePlayersNames: names },
})

let ports
const huge = Buffer.from(JSON.stringify(eco('Huge', Array(700000).fill('p'.repeat(90)))))

before(async () => {
  // Stands in for a service that game servers should not be able to reach.
  const other = await listen((req, res) => {
    requests.other++
    json(res, eco('Not a game server'))
  })

  ports = {
    online: await listen((req, res) => json(res, eco('Test <b>server</b>'))),
    redirect: await listen((req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${other}/frontpage` })
      res.end()
    }),
    // About 64 MB of player names.
    huge: await listen((req, res) => json(res, huge)),
    silent: await listen(() => {}),
  }
})

after(() => servers.forEach(server => server.close()))

const query = (port, options) => queryServer({ type: 'eco', host: '127.0.0.1', port: '', port_query: String(port) }, options)

const queryState = async (type, host, port, portQuery) => {
  const { result } = await queryServer({ type, host, port: String(port || ''), port_query: String(portQuery || '') })
  return JSON.parse(result)
}

// Runs fn while query processes use the records in helpers/fake-dns.js.
const withFakeDns = async (srvPort, fn) => {
  const { NODE_OPTIONS } = process.env
  process.env.NODE_OPTIONS = `--require "${path.join(__dirname, 'helpers/fake-dns.js')}"`
  process.env.FAKE_SRV_PORT = String(srvPort)
  try {
    return await fn()
  } finally {
    delete process.env.FAKE_SRV_PORT
    if (NODE_OPTIONS === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = NODE_OPTIONS
  }
}

test('a query runs in a child process and returns the stored JSON', async () => {
  const { result, failure } = await query(ports.online)
  const state = JSON.parse(result)

  assert.equal(failure, undefined)
  assert.equal(state.name, 'Test <b>server</b>')
  assert.equal(state.numplayers, 2)
  assert.equal(state.connect, '127.0.0.1:3000')
  assert.ok(state.queriedAt > 0)
})

test('games that GameDig renamed can still be queried by their old id', async () => {
  const server = await sourceServer()
  servers.push(server)
  assert.equal((await queryState('tf2', '127.0.0.1', server.port)).numplayers, 3)

  const unknown = await queryServer({ type: 'nosuchgame', host: '127.0.0.1', port: '', port_query: '1' })
  assert.match(unknown.failure, /Invalid game: nosuchgame/)
})

test('redirects are not followed', async () => {
  const { result, failure } = await query(ports.redirect)

  assert.equal(JSON.parse(result).error, true)
  assert.match(failure, /Failed all/)
  assert.equal(requests.other, 0)
})

test('a query that uses too much memory is stopped', async () => {
  const { result, failure } = await query(ports.huge, { memoryMb: 32 })
  const state = JSON.parse(result)

  assert.equal(state.error, true)
  assert.equal(state.message, '[[game-server-query:too-large]]')
  assert.match(failure, /32 MB/)
})

test('a query that takes too long is stopped', async () => {
  const started = Date.now()
  const { result, failure } = await query(ports.silent, { deadline: 300 })

  assert.equal(JSON.parse(result).message, '[[game-server-query:too-slow]]')
  assert.match(failure, /0\.3 seconds/)
  assert.ok(Date.now() - started < 1500)
})

test('an unknown game type fails in the child process', async () => {
  const { result, failure } = await queryServer({ type: 'constructor', host: '127.0.0.1', port: '', port_query: '' })

  assert.equal(JSON.parse(result).error, true)
  assert.ok(failure)
})

test('a query process that cannot be started does not crash the forum', async () => {
  const { execPath } = process
  process.execPath = path.join(__dirname, 'no-such-node')
  let answer
  try {
    answer = await query(ports.online)
  } finally {
    process.execPath = execPath
  }

  assert.equal(JSON.parse(answer.result).message, '[[game-server-query:query-failed]]')
  assert.match(answer.warning, /Could not start a query: .*ENOENT/)
  // Any later error event would be thrown here, and fail the test.
  await new Promise(resolve => setTimeout(resolve, 100))
})

test('one lost packet does not make a server offline', async () => {
  const server = await sourceServer({ drop: 1 })
  servers.push(server)
  const state = await queryState('teamfortress2', '127.0.0.1', '', server.port)
  assert.equal(state.error, undefined)
  assert.equal(state.numplayers, 3)
})

test('the port a server reports is the one to connect to', async () => {
  const same = await sourceServer()
  const separate = await sourceServer({ gamePort: 30000 })
  servers.push(same, separate)

  assert.equal((await queryState('teamfortress2', '127.0.0.1', '', same.port)).connect, `127.0.0.1:${same.port}`)
  assert.equal((await queryState('conanexiles', '127.0.0.1', '', separate.port)).connect, '127.0.0.1:30000')
  assert.equal((await queryState('conanexiles', '127.0.0.1', 7000, separate.port)).connect, '127.0.0.1:7000')
})

test('TeamSpeak 2 is queried on its query port', async () => {
  const server = await teamspeak2Server()
  servers.push(server)
  const state = await queryState('teamspeak2', '127.0.0.1', 8767, server.port)
  assert.equal(state.name, 'TeamSpeak 2 server')
  assert.equal(state.connect, '127.0.0.1:8767')
})

test('Minecraft servers are found through their SRV record', async () => {
  const server = await minecraftServer()
  servers.push(server)

  await withFakeDns(server.port, async () => {
    const [noPort, defaultPort, ownPort] = await Promise.all([
      queryState('minecraft', 'srv.test'),
      queryState('minecraft', 'srv.test', 25565),
      queryState('minecraft', 'plain.test', server.port),
    ])
    assert.equal(noPort.name, 'Minecraft server')
    assert.equal(noPort.connect, 'srv.test')
    assert.equal(defaultPort.name, 'Minecraft server')
    assert.equal(defaultPort.connect, 'srv.test:25565')
    assert.equal(ownPort.connect, `plain.test:${server.port}`)
  })
})

test('a Minecraft server that hides its player counts is online', async () => {
  const [hidden, empty] = [await minecraftServer(null), await minecraftServer({ max: 20, online: 0 })]
  servers.push(hidden, empty)

  const state = await queryState('minecraft', '127.0.0.1', hidden.port)
  assert.equal(state.name, 'Minecraft server')
  assert.deepEqual([state.numplayers, state.maxplayers], ['?', '?'])
  const other = await queryState('minecraft', '127.0.0.1', empty.port)
  assert.deepEqual([other.numplayers, other.maxplayers], [0, 20])
})

test('a host with IPv6 and IPv4 addresses is queried over IPv4', async () => {
  const server = await sourceServer()
  servers.push(server)

  await withFakeDns(1, async () => {
    assert.equal((await queryState('teamfortress2', 'dual.test', server.port)).numplayers, 3)
  })
})

test('games that need a login are not queried', async () => {
  const { message } = await queryState('discord', 'example.com')
  assert.equal(message, '[[game-server-query:needs-login]]')
})

test('eachLimit runs at most the given number at once', async () => {
  let running = 0
  let most = 0
  const done = []

  await eachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
    running++
    most = Math.max(most, running)
    await new Promise(resolve => setTimeout(resolve, 5))
    running--
    done.push(item)
  })

  assert.equal(most, 3)
  assert.deepEqual(done.sort(), [1, 2, 3, 4, 5, 6, 7])
  await eachLimit([], 3, () => assert.fail('not called'))
})
