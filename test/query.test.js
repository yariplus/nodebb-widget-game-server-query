'use strict'

// Runs real queries in child processes against fake servers on 127.0.0.1. Most
// of them are Eco servers, which are queried over plain HTTP.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const path = require('path')
const zlib = require('zlib')
const { queryServer, eachLimit } = require('../lib/query')
const fake = require('./helpers/fake-servers')

const servers = []
const requests = { other: 0 }

const listen = handler => new Promise((resolve) => {
  const server = http.createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})

// Starts one of the servers in helpers/fake-servers.js.
const start = async (name, ...args) => {
  const server = await fake[name](...args)
  servers.push(server)
  return server.port
}

const json = (res, body) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const eco = (name, names = ['a', 'b']) => ({
  Info: { Description: name, OnlinePlayers: names.length, TotalPlayers: 10, OnlinePlayersNames: names },
})

let ports
const huge = Buffer.from(JSON.stringify(eco('Huge', Array(700000).fill('p'.repeat(90)))))
const compressed = zlib.gzipSync(Buffer.alloc(400 * 1024 * 1024, ' '), { level: 1 })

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
    // 400 MB of spaces, compressed to 400 KB.
    compressed: await listen((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
      res.end(compressed)
    }),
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
  const port = await start('sourceServer')
  assert.equal((await queryState('tf2', '127.0.0.1', port)).numplayers, 3)

  const { result } = await queryServer({ type: 'nosuchgame', host: '127.0.0.1', port: '', port_query: '1' })
  assert.equal(JSON.parse(result).message, '[[game-server-query:unknown-game]]')
})

test('redirects are not followed', async () => {
  const { result, failure } = await query(ports.redirect)

  assert.equal(JSON.parse(result).message, '[[game-server-query:no-answer]]')
  assert.match(failure, /^Failed all 2 attempts; .*302/)
  assert.equal(requests.other, 0)
})

test('a query that uses too much memory is stopped', async () => {
  const { result, failure } = await query(ports.huge, { heapMb: 32, processMb: 4096 })

  assert.equal(JSON.parse(result).message, '[[game-server-query:too-large]]')
  assert.match(failure, /too much memory/)
})

test('buffers count towards the memory limit too', async () => {
  const { result, failure } = await query(ports.compressed)

  assert.equal(JSON.parse(result).message, '[[game-server-query:too-large]]')
  assert.match(failure, /too much memory/)
})

test('a server cannot write control characters to the log', async () => {
  const status = `HTTP/1.1 500 \u001b[31mFake\tline ${'x'.repeat(5000)}\r\ncontent-length: 0\r\n\r\n`
  const { failure } = await query(await start('tcpServer', socket => socket.end(status)))
  assert.match(failure, /500/)
  assert.doesNotMatch(failure, /\p{Cc}/u)
  assert.ok(failure.length <= 300)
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

test('the log says why a query process stopped early', async () => {
  const { NODE_OPTIONS } = process.env
  process.env.NODE_OPTIONS = `--import "data:text/javascript,throw new Error('No thread')"`
  let answer
  try {
    answer = await query(ports.online)
  } finally {
    if (NODE_OPTIONS === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = NODE_OPTIONS
  }

  assert.equal(JSON.parse(answer.result).message, '[[game-server-query:query-failed]]')
  assert.equal(answer.warning, 'A query stopped early (exit code 1): Error: No thread')
})

test('one lost packet does not make a server offline', async () => {
  const port = await start('sourceServer', { drop: 1 })
  const state = await queryState('teamfortress2', '127.0.0.1', '', port)
  assert.equal(state.error, undefined)
  assert.equal(state.numplayers, 3)
})

test('the port a server reports is the one to connect to', async () => {
  const same = await start('sourceServer')
  const separate = await start('sourceServer', { gamePort: 30000 })

  assert.equal((await queryState('teamfortress2', '127.0.0.1', '', same)).connect, `127.0.0.1:${same}`)
  assert.equal((await queryState('conanexiles', '127.0.0.1', '', same)).connect, `127.0.0.1:${same}`)
  assert.equal((await queryState('conanexiles', '127.0.0.1', '', separate)).connect, '127.0.0.1:30000')
  assert.equal((await queryState('conanexiles', '127.0.0.1', 7000, separate)).connect, '127.0.0.1:7000')
})

test('the usual query port is tried for a server on another port', async () => {
  // Enshrouded has a fixed query port. The server on it must be the right one.
  await start('sourceServer', { port: 15637, gamePort: 15700 })
  const [right, other] = await Promise.all([
    queryState('enshrouded', '127.0.0.1', 15700),
    queryState('enshrouded', '127.0.0.1', 15800),
  ])
  assert.equal(right.name, 'Source server')
  assert.equal(right.connect, '127.0.0.1:15700')
  assert.equal(other.message, '[[game-server-query:no-answer]]')
})

test('Rust and Sandstorm servers are found on their usual query port, but not the ones next to them', async () => {
  await Promise.all([['rust', 1], ['rust', 2], ['insurgencysandstorm', 29]].map(async ([type, offset]) => {
    const own = await start('sourceServer', { reported: port => port - offset })
    const state = await queryState(type, '127.0.0.1', own - offset)
    assert.equal(state.name, 'Source server', type)
    assert.equal(state.connect, `127.0.0.1:${own - offset}`)

    const neighbour = await start('sourceServer', { gamePort: 28100 })
    assert.equal((await queryState(type, '127.0.0.1', neighbour - offset)).message, '[[game-server-query:no-answer]]')
  }))
})

test('Unturned shows the port that players enter', async () => {
  // The two servers report the port of the game and their own port.
  for (const next of [1, 0]) {
    const server = await fake.sourceServer({ reported: port => port + next })
    servers.push(server)
    assert.equal((await queryState('unturned', '127.0.0.1', '', server.port)).connect, `127.0.0.1:${server.port}`)
  }
})

test('players without a name are not listed', async () => {
  const player = name => Buffer.concat([Buffer.from(`\0${name}\0`), Buffer.alloc(8, 1)])
  const players = Buffer.concat([Buffer.from([3]), player(''), player('Ann'), player(' ')])
  const state = await queryState('counterstrike2', '127.0.0.1', await start('sourceServer', { players }))
  assert.deepEqual(state.players.map(({ name }) => name), ['Ann'])
  assert.equal(state.numplayers, 3)
})

test('FiveM names have no color codes', async () => {
  const port = await listen((req, res) => json(res, req.url === '/players.json' ? [{ name: '^1Ann', ping: 20 }] : { version: 7 }))
  await start('fivemServer', port)
  const state = await queryState('gta5f', '127.0.0.1', port)
  assert.equal(state.name, 'Red City')
  assert.deepEqual(state.players.map(player => player.name), ['Ann'])
})

test('Xonotic and Nexuiz show names without color codes', async () => {
  const info = { hostname: '^xF80Pok\u00f3j ^7\u2605 CTF^^', sv_maxclients: 16, mapname: 'dance' }
  const teams = await start('quakeServer', info, ['3 45 1 "^1Red ^xF0FAnn"', '5 60 2 "^xf80J\u00fcrgen"', '0 0 1 "[BOT]Eureka"', '4 30 1 ""'])
  const noTeams = await start('quakeServer', info, ['3 45 "^1Red ^xF0FAnn"', '5 60 "123"'])

  for (const type of ['xonotic', 'nexuiz']) {
    const team = await queryState(type, '127.0.0.1', teams)
    assert.equal(team.name, 'Pok\u00f3j \u2605 CTF^')
    assert.deepEqual(team.players.map(player => player.name), ['Red Ann', 'J\u00fcrgen'])
    assert.deepEqual(team.bots.map(player => player.name), ['[BOT]Eureka'])

    const alone = await queryState(type, '127.0.0.1', noTeams)
    assert.deepEqual(alone.players.map(player => player.name), ['Red Ann', '123'])
  }
})

test('older Quake games show their map, password and names without color codes', async () => {
  const quake = await start('quakeServer', { hostname: 'QW', map: 'dm4', needpass: 3 }, ['1 5 10 30 "Ann" "base" 4 4'], 'n')
  const state = await queryState('quake', '127.0.0.1', quake)
  assert.deepEqual([state.name, state.map, state.password], ['QW', 'dm4', true])

  const hexen = await start('quakeServer', { hostname: 'Hexen', map: 'demo1', needpass: 1 }, [], '\xffn')
  const hexenState = await queryState('hexen2', '127.0.0.1', '', hexen)
  assert.deepEqual([hexenState.name, hexenState.map, hexenState.password], ['Hexen', 'demo1', true])

  const alien = await start('quakeServer', { hostname: '^5Arena', mapname: 'dm-dynamo', needpass: 2 }, ['5 20 "^1Bob"'], 'print\n')
  const arena = await queryState('alienarena', '127.0.0.1', alien)
  assert.deepEqual([arena.name, arena.map, arena.password], ['Arena', 'dm-dynamo', false])
  assert.deepEqual(arena.players.map(player => player.name), ['Bob'])
})

test('Call of Duty shows its version', async () => {
  const state = await queryState('cod4mw', '127.0.0.1', await start('quakeServer', { sv_hostname: 'CoD4', shortversion: '1.7' }))
  assert.deepEqual([state.name, state.version], ['CoD4', '1.7'])
})

test('the password is true or false', async () => {
  const passwords = async (type, name, ...lists) => Promise.all(lists.map(async list =>
    (await queryState(type, '127.0.0.1', '', await start(name, ...list))).password))
  assert.deepEqual(await passwords('q3a', 'quakeServer', [{ g_needpass: 0 }], [{ g_needpass: 1 }], [{}]), [false, true, false])
  assert.deepEqual(await passwords('unrealtournament2004', 'unrealServer', [{}], [{ GamePassword: 'True' }], [{}, 1]), [false, true, false])
})

test('a server that does not answer every request is online', async () => {
  const fivem = await queryState('gta5f', '127.0.0.1', await start('fivemServer'))
  assert.equal(fivem.name, 'Red City')
  assert.deepEqual([fivem.numplayers, fivem.maxplayers], [5, 48])

  // Says that it has 9 players, but sends none of them.
  const source = await queryState('teamfortress2', '127.0.0.1', await start('sourceServer', { players: Buffer.from([9, 0]) }))
  assert.equal(source.name, 'Source server')
  assert.deepEqual([source.numplayers, source.maxplayers], [3, 24])

  const gamespy = await queryState('unrealtournament', '127.0.0.1', '', await start('gamespyServer'))
  assert.deepEqual([gamespy.name, gamespy.numplayers, gamespy.maxplayers], ['UT server', 12, 16])

  const samp = await queryState('gtasam', '127.0.0.1', await start('sampServer', 0))
  assert.equal(samp.name, 'SA-MP server')
  assert.deepEqual([samp.numplayers, samp.maxplayers], [0, 50])
  const rules = await queryState('gtasam', '127.0.0.1', await start('sampServer', 0, { mapname: 'San Andreas', version: '0.3.7' }))
  assert.deepEqual([rules.map, rules.version], ['San Andreas', '0.3.7'])
})

test('TeamSpeak 2 is queried on its query port', async () => {
  const port = await start('teamspeak2Server')
  const state = await queryState('teamspeak2', '127.0.0.1', 8767, port)
  assert.equal(state.name, 'TeamSpeak 2 server')
  assert.equal(state.connect, '127.0.0.1:8767')
  assert.deepEqual([state.numplayers, state.maxplayers], [1, 16])
})

test('TeamSpeak 3 does not count the query as a player', async () => {
  const state = await queryState('teamspeak3', '127.0.0.1', '', await start('teamspeak3Server'))
  assert.equal(state.name, 'A| B')
  assert.equal(state.password, true)
  assert.deepEqual(state.players.map(player => player.name), ['B|o|b'])
  assert.deepEqual([state.numplayers, state.maxplayers], [1, 32])
  assert.equal(state.connect, '127.0.0.1:9987')

  const noList = await queryState('teamspeak3', '127.0.0.1', '', await start('teamspeak3Server', { list: false }))
  assert.equal(noList.numplayers, 1)
})

test('a server without a name or player limit shows its host and a question mark', async () => {
  const state = await queryState('mgm', '127.0.0.1', '', await start('mumbleServer'))
  assert.equal(state.name, '127.0.0.1')
  assert.deepEqual([state.numplayers, state.maxplayers], [2, '?'])
  assert.equal(state.connect, '127.0.0.1:64738')
  assert.equal(state.version, '')
})

test('Minecraft servers are found through their SRV record', async () => {
  const port = await start('minecraftServer')

  await withFakeDns(port, async () => {
    const [noPort, defaultPort, ownPort] = await Promise.all([
      queryState('minecraft', 'srv.test'),
      queryState('minecraft', 'srv.test', 25565),
      queryState('minecraft', 'plain.test', port),
    ])
    assert.equal(noPort.name, 'Minecraft server')
    assert.equal(noPort.connect, 'srv.test')
    assert.equal(defaultPort.name, 'Minecraft server')
    assert.equal(defaultPort.connect, 'srv.test:25565')
    assert.equal(ownPort.connect, `plain.test:${port}`)

    // Like in the game, the record is for players who don't enter a port. A query
    // port belongs to the server it points to.
    const [otherPort, queryPort] = await Promise.all([
      queryState('minecraft', 'srv.test', port),
      queryState('minecraft', 'srv.test', '', await start('minecraftServer', { description: 'Query port' })),
    ])
    assert.equal(otherPort.message, '[[game-server-query:no-answer]]')
    // A record without a server must not lead to one on this machine.
    assert.equal((await queryState('minecraft', 'none.test')).message, '[[game-server-query:no-answer]]')
    assert.equal(queryPort.name, 'Query port')
    assert.equal(queryPort.connect, 'srv.test')
  })
})

test('a Minecraft server that hides its player counts is online', async () => {
  const [hidden, empty] = await Promise.all([null, { max: 20, online: 0 }].map(async players =>
    queryState('minecraft', '127.0.0.1', await start('minecraftServer', { players }))))
  assert.equal(hidden.name, 'Minecraft server')
  assert.deepEqual([hidden.numplayers, hidden.maxplayers], ['?', '?'])
  assert.deepEqual([empty.numplayers, empty.maxplayers], [0, 20])
})

test('every kind of Minecraft server name is read', async () => {
  const names = [
    '\u00a7aGreen\nline',
    { text: 'Green', extra: ['\n', { text: 'li', extra: [{ text: 'ne' }] }] },
    ['', { text: 'Green ' }, 'line'],
  ]
  const states = await Promise.all(names.map(async description =>
    queryState('minecraft', '127.0.0.1', await start('minecraftServer', { description }))))
  assert.deepEqual(states.map(state => state.name), ['Green line', 'Green line', 'Green line'])
})

test('Minecraft color codes are not shown', async () => {
  const sample = [{ name: '\u00a76Vote \u00a7aat', id: '0' }, { name: '\u00a77', id: '0' }, { name: 'Bob', id: '1' }]
  const port = await start('minecraftServer', { version: '\u00a74Paper 1.21', players: { max: 20, online: 3, sample } })
  const state = await queryState('minecraft', '127.0.0.1', port)
  assert.equal(state.version, 'Paper 1.21')
  assert.deepEqual(state.players.map(player => player.name), ['Vote at', 'Bob'])
  assert.equal(state.numplayers, 3)
})

test('a server for both Minecraft editions shows the one that was picked', async () => {
  const port = await start('minecraftServer')
  await start('bedrockServer', port, 'Bedrock server')
  const [java, bedrock] = await Promise.all(['minecraft', 'mbe'].map(type => queryState(type, '127.0.0.1', '', port)))
  assert.deepEqual([java.name, java.numplayers, java.maxplayers], ['Minecraft server', 3, 20])
  assert.deepEqual([bedrock.name, bedrock.numplayers, bedrock.maxplayers], ['Bedrock server', 5, 30])
  assert.equal(bedrock.map, 'World')
})

test('a Minecraft status that ends in a packet of its own is read', async () => {
  const port = await start('minecraftServer', { split: 1 })
  assert.equal((await queryState('minecraft', '127.0.0.1', port)).name, 'Minecraft server')
})

test('a Minecraft server found by its query port shows the port to connect to', async () => {
  const port = await start('minecraftServer', { description: 'Caf\u00e9 \u2605' })
  const queryPort = await start('minecraftQueryServer', port, 'Caf\u00e9 ?')
  assert.equal(queryPort, port)

  // Players see the name and counts in the status, not these.
  const both = await queryState('minecraft', '127.0.0.1', '', port)
  assert.equal(both.name, 'Caf\u00e9 \u2605')
  assert.deepEqual([both.numplayers, both.maxplayers], [3, 20])
  assert.equal(both.connect, `127.0.0.1:${port}`)

  const queryOnly = await queryState('minecraft', '127.0.0.1', '', await start('minecraftQueryServer', 0, '\u00a76\u00a7lCaf\u00e9'))
  assert.equal(queryOnly.name, 'Caf\u00e9')
  assert.deepEqual([queryOnly.map, queryOnly.version], ['world', '1.21'])
  assert.deepEqual([queryOnly.numplayers, queryOnly.maxplayers], [7, 50])
  assert.equal(queryOnly.connect, '127.0.0.1:25570')

  // PocketMine sends UTF-8.
  const pocketMine = await start('minecraftQueryServer', 0, '\u00a76Caf\u00e9 \u2605', 'utf8')
  assert.equal((await queryState('mbe', '127.0.0.1', '', pocketMine)).name, 'Caf\u00e9 \u2605')
})

test('a host with IPv6 and IPv4 addresses is queried over IPv4', async () => {
  const port = await start('sourceServer')

  await withFakeDns(1, async () => {
    assert.equal((await queryState('teamfortress2', 'dual.test', port)).numplayers, 3)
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
