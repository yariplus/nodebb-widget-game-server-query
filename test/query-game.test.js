'use strict'

// Queries for games that GameDig finds in a public list, with a fake list. These
// run in this process, so that the tests can replace GameDig's HTTP requests.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const dns = require('dns')
const { getServer } = require('../lib/servers')
const { queryGame, plainText } = require('../lib/query-game')
const { sourceServer } = require('./helpers/fake-servers')

const ADDRESS = '203.0.113.7'
const { lookup } = dns.promises
let gamedig

before(async () => {
  gamedig = await import('gamedig')
  dns.promises.lookup = async () => ({ address: ADDRESS, family: 4 })
})

after(() => { dns.promises.lookup = lookup })

// Queries play.test, where every HTTP request gets `reply`.
const query = (type, reply, data) => {
  const { protocol } = gamedig.games[type].options
  gamedig.protocols[protocol].prototype.request = async () => structuredClone(reply)
  return queryGame(getServer({ type, host: 'play.test', ...data }), gamedig)
}

test('servers are found in a list by host name and by IP address', async () => {
  const luanti = address => ({ list: [{ address, port: 30000, name: 'Listed', clients: 3, clients_max: 20 }] })
  const rage = host => [{ id: `${host}:22005`, servers: [{ id: `${host}:22005`, name: 'Listed', players: { amount: 5, max: 100 } }] }]

  for (const host of ['play.test', ADDRESS]) {
    const minetest = await query('minetest', luanti(host))
    assert.equal(minetest.name, 'Listed')
    assert.equal(minetest.connect, 'play.test:30000')
    assert.equal((await query('gta5r', rage(host))).connect, 'play.test:22005')
  }

  for (const host of ['play.test', 'PLAY.test']) {
    assert.equal((await query('minetest', luanti('Play.test'), { host })).name, 'Listed')
    assert.equal((await query('gta5r', rage('Play.test'), { host })).name, 'Listed')
  }
  await assert.rejects(query('minetest', luanti('other.test')), { message: '[[game-server-query:not-listed]]' })
})

test('a list that is gone is not the same as a server that is not in it', async () => {
  gamedig.protocols.minetest.prototype.request = async () => { throw new Error('Response code 404 (Not Found)') }
  await assert.rejects(queryGame(getServer({ type: 'minetest', host: 'play.test' }), gamedig), { message: '[[game-server-query:no-answer]]' })
})

test('Vintage Story servers are found in their list', async () => {
  const requests = []
  gamedig.protocols.vintagestorymaster.prototype.request = async (params) => {
    requests.push(params)
    return { data: [{ serverIP: 'Play.test:42420', serverName: 'Listed', players: '0', maxPlayers: '16', gameVersion: '1.21' }] }
  }
  const state = await queryGame(getServer({ type: 'vintagestory', host: 'play.test' }), gamedig)
  assert.equal(state.name, 'Listed')
  assert.equal(state.connect, 'play.test:42420')
  assert.deepEqual([state.numplayers, state.maxplayers], [0, 16])
  // The list answers got's own name with an error.
  assert.ok(requests.every(({ headers }) => headers['user-agent'] === 'nodebb-widget-game-server-query'))
})

test('Hytale shows the port that players connect to', async () => {
  const state = await query('hytale', { Server: { Name: 'Orbis', MaxPlayers: 100 } })
  assert.equal(state.name, 'Orbis')
  assert.equal(state.connect, 'play.test:5520')
  // The server didn't say how many players there are.
  assert.deepEqual([state.numplayers, state.maxplayers], ['?', 100])
})

test('games without a query port ignore the one in the widget', async () => {
  const list = { access_token: 'x', sessions: [{
    attributes: { ADDRESSBOUND_s: '0.0.0.0:7787', SERVERNAME_s: 'Squad server' },
    totalPlayers: 40,
    settings: { maxPublicPlayers: 100 },
    publicPlayers: [],
  }] }

  for (const data of [{}, { port_query: '27165' }, { port: '7787', port_query: '27165' }]) {
    const state = await query('squad', list, data)
    assert.equal(state.name, 'Squad server')
    assert.equal(state.connect, 'play.test:7787')
  }
})

test('players without a name are not counted', async () => {
  const state = await query('kspd', { server_name: 'KSP', max_players: 20, port: 6702, players: 'Ann, Bob' })
  assert.equal(state.players.map(player => player.name).join(), 'Ann,Bob')
  assert.equal(state.numplayers, 2)
})

test('players are counted if the server only sends their names', async () => {
  const state = await query('eldewrito', { name: 'Halo', maxPlayers: 16, port: 11774, players: [{ name: 'Ann' }] })
  assert.deepEqual([state.numplayers, state.maxplayers], [1, 16])
  assert.equal(state.connect, 'play.test:11774')
})

test('a Factorio server that is not in the list says so', async () => {
  gamedig.protocols.factorio.prototype.request = async () => { throw new Error('Response code 404 (Not Found)') }
  await assert.rejects(queryGame(getServer({ type: 'factorio', host: 'play.test' }), gamedig), { message: '[[game-server-query:not-listed]]' })
})

test('the usual query port is tried for games where GameDig has only that one, or an offset', async () => {
  // Stands in for the usual query port of Icarus, 27015.
  const server = await sourceServer({ gamePort: 17777 })
  const { options } = gamedig.games.icarus
  const { port } = options
  options.port = server.port
  // DayZ servers often keep 27016. GameDig has only the distance to the default port.
  const dayz = gamedig.games.dayz.options
  const { port_query_offset } = dayz
  dayz.port_query_offset = server.port - dayz.port
  try {
    const custom = await queryGame(getServer({ type: 'dayz', host: '127.0.0.1', port: '17777' }), gamedig)
    assert.equal(custom.connect, '127.0.0.1:17777')
    const state = await queryGame(getServer({ type: 'icarus', host: '127.0.0.1', port: '17777' }), gamedig)
    assert.equal(state.name, 'Source server')
    assert.equal(state.connect, '127.0.0.1:17777')
    await assert.rejects(queryGame(getServer({ type: 'icarus', host: '127.0.0.1', port: '17778' }), gamedig), { message: '[[game-server-query:no-answer]]' })
  } finally {
    options.port = port
    dayz.port_query_offset = port_query_offset
    server.close()
  }
})

test('Unreal Tournament 3 and Call of Duty have their own field for the password', async () => {
  // Each of them extends the protocol that is replaced here.
  for (const [type, base, field] of [['unrealtournament3', 'gamespy3', 's7'], ['cod4mw', 'quake2', 'pswrd']]) {
    const { prototype } = gamedig.protocols[base]
    const { run } = prototype
    try {
      for (const value of [0, 1]) {
        prototype.run = async (state) => { state.raw = { [field]: String(value) } }
        const state = await queryGame(getServer({ type, host: 'play.test' }), gamedig)
        assert.equal(state.password, value === 1, type)
      }
    } finally {
      prototype.run = run
    }
  }
})

test('the time is unknown when GameDig does not measure it', async () => {
  const hytale = await query('hytale', { Server: { Name: 'Orbis' } })
  assert.equal(hytale.ping, '?')
})

test('text that is not text is left out, and long text is cut off', async () => {
  const state = await query('hytale', { Server: { Name: 'Orbis' }, Universe: { DefaultWorld: { toString: 1 } }, Players: [{ Name: ['x'] }, { Name: 7 }, { Name: 'x'.repeat(5000) }] })
  assert.equal(state.map, '')
  assert.deepEqual(state.players.map(player => player.name), ['7', 'x'.repeat(512)])
})

test('IPv6 addresses are in brackets in web requests', async () => {
  const core = Object.getPrototypeOf(gamedig.protocols.valve.prototype)
  const { request } = core
  const urls = []
  core.request = async ({ url }) => {
    urls.push(url)
    return { Info: { Description: 'Eco' }, status: '200', name: 'TShock', players: [] }
  }
  try {
    // One of these uses the host in the address, the other one the IP address.
    for (const type of ['eco', 'terrariatshock']) {
      const state = await queryGame(getServer({ type, host: '2001:db8::1', port_query: '7000' }), gamedig)
      assert.match(state.connect, /^\[2001:db8::1\]:/)
    }
  } finally {
    core.request = request
  }
  assert.deepEqual(urls, ['http://[2001:db8::1]:7000/frontpage', 'http://[2001:db8::1]:7000/v2/server/status'])
})

test('Terraria shows the world, version and password', async () => {
  const server = { status: '200', name: 'TShock', world: 'Forest', serverversion: 'v1.4.4.9', serverpassword: true, players: [], playercount: 0, maxplayers: 8 }
  const state = await query('terrariatshock', server)
  assert.deepEqual([state.map, state.version, state.password], ['Forest', 'v1.4.4.9', true])
  assert.deepEqual([state.numplayers, state.maxplayers], [0, 8])
})

test('a game that needs a port says so', async () => {
  await assert.rejects(query('renown', { access_token: 'x', sessions: [] }), { message: '[[game-server-query:needs-port]]' })
})

test('plainText reads every kind of Minecraft text', () => {
  assert.equal(plainText('a'), 'a')
  assert.equal(plainText({ text: 'a', extra: [{ text: 'b', extra: ['c'] }, 'd', ['e']] }), 'abcde')
  assert.equal(plainText({ extra: [{ text: 1 }] }), '1')
  assert.equal(plainText(null), '')
  assert.equal(plainText(undefined), '')
})
