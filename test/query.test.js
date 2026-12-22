'use strict'

// Runs real queries in child processes against fake Eco servers on 127.0.0.1.
// Eco is queried over plain HTTP, which makes it easy to fake.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const { queryServer, eachLimit } = require('../lib/query')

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
  const old = await queryServer({ type: 'tf2', host: '127.0.0.1', port: '', port_query: '1' })
  assert.match(old.failure, /Failed all 1 attempts/)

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
