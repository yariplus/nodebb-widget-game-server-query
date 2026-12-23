'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')

const { games } = require('gamedig')
const servers = require('../lib/servers')

const terraria = { name: 'Terraria', options: { port: 7777, port_query_offset: 101, protocol: 'terraria' } }
const teamspeak = { name: 'TeamSpeak 3', options: { port: 9987, protocol: 'teamspeak3' } }

test('getServer needs a type and a host', () => {
  assert.equal(servers.getServer({ type: 'minecraft' }), null)
  assert.equal(servers.getServer({ host: 'example.com' }), null)
  assert.equal(servers.getServer({ type: ' ', host: ' ' }), null)
  assert.equal(servers.getServer(), null)
})

test('findGameId finds current and renamed games', () => {
  const games = { teamfortress2: { extra: { old_id: 'tf2' } }, minecraft: {} }
  assert.equal(servers.findGameId(games, 'minecraft'), 'minecraft')
  assert.equal(servers.findGameId(games, 'tf2'), 'teamfortress2')
  assert.equal(servers.findGameId(games, 'constructor'), null)
})

test('findGameId finds the ids from version 1.1 that GameDig does not list', () => {
  const ids = { flashpoint: 'ofcwc', minecraftpe: 'mbe', minecraftping: 'minecraft', mumbleping: 'mumble', operationflashpoint: 'ofcwc' }
  for (const [old, current] of Object.entries(ids)) {
    assert.equal(servers.findGameId(games, old), current)
    assert.ok(Object.hasOwn(games, current), current)
  }
})

test('getUnsupported only matches the games that cannot be queried', () => {
  const find = message => new Set(Object.values(games)
    .filter(game => servers.getUnsupported(game) === `[[game-server-query:${message}]]`)
    .map(game => game.options.protocol))
  assert.deepEqual([...find('needs-login')].sort(), ['discord', 'farmingsimulator', 'hawakening', 'nadeo', 'palworld', 'scpsl'])
  assert.deepEqual([...find('list-gone')].sort(), ['altvmp', 'geneshift'])
})

test('fixGames corrects the games that GameDig has', () => {
  const list = { hytale: { options: { port: 5523, protocol: 'hytale' } } }
  servers.fixGames(list)
  assert.deepEqual(list.hytale.options, { port: 5520, port_query_offset: 3, protocol: 'hytale' })
  servers.fixGames({})
})

test('the corrected ports are tried on top of those that GameDig tries', () => {
  const list = structuredClone(games)
  servers.fixGames(list)
  // The ports that GameDig tries, see lib/QueryRunner.js.
  const gamedigTries = ({ options: { port: defaultPort, port_query, port_query_offset } }, port = defaultPort) =>
    [...[port_query_offset || 0].flat().map(offset => port + offset), port === defaultPort && port_query, port].filter(Boolean)

  for (const type of ['assettocorsa', 'insurgencysandstorm', 'rust', 'spaceengineers', 'vrising']) {
    // With a port, nothing comes before the ones that GameDig tries for it.
    assert.deepEqual(gamedigTries(list[type], 5000), gamedigTries(games[type], 5000), type)
    // Without a port, those are still tried, but after the right ones.
    const all = [...gamedigTries(list[type]), ...servers.OLD_QUERY_PORTS[type] || []]
    for (const port of gamedigTries(games[type])) assert.ok(all.includes(port), `${type} ${port}`)
  }

  assert.equal(gamedigTries(list.hytale)[0], 5523)
  assert.equal(gamedigTries(list.unturned)[0], 27015)
  assert.equal(gamedigTries(list.vrising)[0], 9877)
  assert.equal(gamedigTries(list.spaceengineers)[0], 27016)
  assert.ok(gamedigTries(list.assettocorsa).includes(8081))
})

test('getServer trims settings and adds a key', () => {
  const server = servers.getServer({ type: 'minecraft', host: ' example.com ', port: 25565 })
  assert.deepEqual(
    { ...server, key: undefined },
    { type: 'minecraft', host: 'example.com', port: '25565', port_query: '', key: undefined }
  )
  assert.match(server.key, /^[0-9a-f]{40}$/)
})

test('keys do not collide when settings concatenate the same way', () => {
  const key = data => servers.getServer({ type: 'minecraft', ...data }).key

  assert.notEqual(key({ host: '10.0.0.1', port: '25565' }), key({ host: '10.0.0.12', port: '5565' }))
  assert.notEqual(key({ host: 'a.b.com' }), key({ host: 'ab.com' }))
  assert.notEqual(key({ host: 'h', port: '25565' }), key({ host: 'h', port_query: '25565' }))
})

test('keys ignore host case and number vs string ports', () => {
  const a = servers.getServer({ type: 'minecraft', host: 'Example.COM', port: 25565 })
  const b = servers.getServer({ type: 'minecraft', host: 'example.com', port: '25565' })
  assert.equal(a.key, b.key)
})

test('getServers skips drafts, other widgets and duplicates', () => {
  const widget = (data, name = 'gsq') => ({ widget: name, data })
  const areas = [
    { location: 'sidebar', data: [widget({ type: 'minecraft', host: 'a' }), widget({ type: 'minecraft', host: 'a' })] },
    { location: 'footer', data: [widget({ type: 'minecraft', host: 'b' }), widget({ html: 'x' }, 'html'), widget({ type: 'minecraft' })] },
    { location: 'drafts', data: [widget({ type: 'minecraft', host: 'c' })] },
    { location: 'header' },
  ]

  assert.deepEqual(servers.getServers(areas).map(s => s.host), ['a', 'b'])
})

test('queryOptions sends the port as a number', () => {
  const server = servers.getServer({ type: 'terrariatshock', host: 'h', port: '7777' })
  assert.deepEqual(servers.queryOptions(server, terraria), { type: 'terrariatshock', host: 'h', maxRetries: 2, port: 7777 })
})

test('queryOptions queries only the query port when one is set', () => {
  const server = servers.getServer({ type: 'terrariatshock', host: 'h', port: '7777', port_query: '7900' })
  assert.deepEqual(servers.queryOptions(server, terraria), { type: 'terrariatshock', host: 'h', maxRetries: 2, port: 7900, givenPortOnly: true })
})

test('queryOptions uses teamspeakQueryPort for TeamSpeak 3', () => {
  const server = servers.getServer({ type: 'teamspeak3', host: 'h', port: '9987', port_query: '10022' })
  assert.deepEqual(servers.queryOptions(server, teamspeak), { type: 'teamspeak3', host: 'h', maxRetries: 2, port: 9987, givenPortOnly: true, teamspeakQueryPort: 10022 })
})

test('queryOptions uses the default port for ports that are missing or not valid', () => {
  const server = servers.getServer({ type: 'terrariatshock', host: 'h', port: 'abc', port_query: '70000' })
  assert.deepEqual(servers.queryOptions(server, terraria), { type: 'terrariatshock', host: 'h', maxRetries: 2, port: 7777 })
})

test('queryOptions ignores the query port of games that are found by their game port', () => {
  const options = (type, data) => servers.queryOptions(servers.getServer({ type, host: 'h', ...data }), games[type])
  const common = { host: 'h', maxRetries: 2, givenPortOnly: true }
  const list = { ...common, socketTimeout: 6000 }

  assert.deepEqual(options('squad', { port: '7788', port_query: '27165' }), { type: 'squad', port: 7788, ...list })
  assert.deepEqual(options('squad', { port_query: '27165' }), { type: 'squad', port: 7787, ...list })
  // Version 1.1 queried this one on another port, with another protocol.
  assert.deepEqual(options('mumble', { port_query: '27800' }), { type: 'mumble', port: 64738, ...common })
  // Factorio has no default game port in GameDig, only a query port.
  assert.deepEqual(options('factorio'), { type: 'factorio', ...list })
})

test('queryOptions leaves time to download a public list', () => {
  const list = { options: { protocol: 'vintagestory' } }
  assert.equal(servers.queryOptions(servers.getServer({ type: 'x', host: 'h' }), list).socketTimeout, 6000)
  assert.equal(servers.queryOptions(servers.getServer({ type: 'x', host: 'h' }), terraria).socketTimeout, undefined)
})

test('cleanName joins lines with a space and keeps the rest', () => {
  assert.equal(servers.cleanName('Line one\nLine two'), 'Line one Line two')
  assert.equal(servers.cleanName(' Stonebound \r\n  Pack '), 'Stonebound Pack')
  assert.equal(servers.cleanName(undefined), '')
  // A long name isn't cut off in the middle of an emoji.
  assert.equal(servers.cleanName(`${'x'.repeat(servers.MAX_TEXT - 1)}\u{1F600}`), 'x'.repeat(servers.MAX_TEXT - 1))
})

test('cleanName is fast on a name full of spaces', () => {
  const start = process.cpuUsage()
  assert.equal(servers.cleanName(`A${' '.repeat(1000000)}B`).length, servers.MAX_TEXT)
  assert.equal(servers.cleanName(`A${' '.repeat(1000000)}\nB`), 'A B')
  assert.ok(process.cpuUsage(start).user < 1000000)
})

test('shapeResult adds queriedAt and cleans the name', () => {
  const server = servers.getServer({ type: 'terrariatshock', host: 'h' })
  const result = servers.shapeResult(server, { name: 'A\nB', numplayers: 1, connect: 'h:7777' }, terraria, 123)
  assert.deepEqual(result, { name: 'A B', numplayers: 1, connect: 'h:7777', queriedAt: 123 })
  assert.equal(servers.shapeResult(server, { name: ' ', connect: 'h:7777' }, terraria, 123).name, 'h')
})

test('shapeResult shows the address to connect to', () => {
  const connect = (data, state, game, reported) => servers.shapeResult(servers.getServer({ type: 'x', host: 'h', ...data }), state, game, 1, reported).connect
  const quake = { options: { port: 28960, protocol: 'quake3' } }
  const minecraft = { options: { port: 25565, protocol: 'minecraft' } }

  // The configured port always wins.
  assert.equal(connect({ port: '7000', port_query: '7900' }, { connect: 'h:7900', queryPort: 7900 }, terraria), 'h:7000')
  // Otherwise the port that the server reports.
  assert.equal(connect({ port_query: '7900' }, { connect: 'h:30000', queryPort: 7900 }, terraria), 'h:30000')
  assert.equal(connect({ port_query: '7900' }, { connect: 'h:7900', queryPort: 7900 }, terraria, 7900), 'h:7900')
  assert.equal(connect({}, { connect: 'h:7900', queryPort: 7900 }, terraria, 0), 'h:7777')
  // If it doesn't report one, the default port for games with a separate query
  // port, and the queried port for the others.
  assert.equal(connect({ port_query: '7900' }, { connect: 'h:7900', queryPort: 7900 }, terraria), 'h:7777')
  assert.equal(connect({}, { connect: 'h:7878', queryPort: 7878 }, terraria), 'h:7777')
  assert.equal(connect({ port_query: '28961' }, { connect: 'h:28961', queryPort: 28961 }, quake), 'h:28961')
  assert.equal(connect({ port_query: '25575' }, { connect: 'h:25575', queryPort: 25575 }, minecraft), 'h:25565')
  assert.equal(connect({}, { connect: 'h:25565', queryPort: 25565 }, minecraft), 'h:25565')
  assert.equal(connect({ port_query: '10022' }, { connect: 'h:9987', queryPort: 9987 }, teamspeak), 'h:9987')
  // IPv6 addresses need brackets.
  assert.equal(connect({ host: '::1', port: '7000' }, { connect: '::1:7878', queryPort: 7878 }, terraria), '[::1]:7000')
  assert.equal(connect({ host: '::1' }, { connect: '::1:28960', queryPort: 28960 }, quake), '[::1]:28960')
  assert.equal(connect({ host: '::1' }, { connect: '::1:30000', queryPort: 7878 }, terraria), '[::1]:30000')
  // The host that the server reports can be one that only works on its own network.
  assert.equal(connect({}, { connect: '10.0.0.5:25200', queryPort: 47200 }, quake), 'h:25200')
  // Any other text that it sends is not shown.
  assert.equal(connect({}, { connect: 'h:://evil.test/long text', queryPort: 7788 }, quake), 'h')
  assert.equal(connect({ host: '::1' }, { connect: '::1:[object Object]', queryPort: 7788 }, quake), '[::1]')
  // Some games have no default port.
  assert.equal(connect({}, { connect: 'h:undefined', queryPort: undefined }, { options: { protocol: 'renown' } }), 'h')
})

test('shapeError keeps the message', () => {
  assert.deepEqual(servers.shapeError(new Error('Failed all 2 attempts'), 5), { error: true, message: 'Failed all 2 attempts', queriedAt: 5 })
  assert.deepEqual(servers.shapeError('boom', 5), { error: true, message: 'boom', queriedAt: 5 })
})

test('readState reports fresh results as online, whatever the name', () => {
  const state = servers.readState(JSON.stringify({ name: 'Error', queriedAt: 1000 }), 2000)
  assert.equal(state.error, false)
  assert.equal(state.name, 'Error')
})

test('readState reports stored failures as offline', () => {
  const state = servers.readState(JSON.stringify({ error: true, message: 'x', queriedAt: 1000 }), 2000)
  assert.equal(state.error, true)
  assert.equal(state.message, 'x')
})

test('readState reports old or undated results as stale', () => {
  const old = servers.readState(JSON.stringify({ name: 'A', queriedAt: 0 }), servers.STALE_AFTER + 1)
  assert.equal(old.error, true)
  assert.equal(old.stale, true)
  // Templates that don't check for errors would show the server as online.
  assert.equal(old.name, undefined)

  const undated = servers.readState(JSON.stringify({ name: 'A' }), 1)
  assert.equal(undated.stale, true)
})

test('readState handles unreadable results', () => {
  assert.equal(servers.readState('{', 1).error, true)
  assert.equal(servers.readState('null', 1).error, true)
})

test('isValidHost accepts host names and IP addresses only', () => {
  for (const host of ['example.com', 'play.example.com', 'localhost', '10.0.0.1', '::1', '2001:db8::1', 'bücher.example']) {
    assert.equal(servers.isValidHost(host), true, host)
  }
  for (const host of ['example.com/path', 'example.com:25565', 'user@example.com', 'a b', 'example.com?x', 'example.com#x', '[::1]', 'a\\b', 'x'.repeat(254)]) {
    assert.equal(servers.isValidHost(host), false, host)
  }
})

test('servers with an invalid host are marked and never queried', () => {
  const server = servers.getServer({ type: 'eco', host: 'example.com/x' })
  assert.equal(server.invalid, true)

  const areas = [{ location: 'sidebar', data: [{ widget: 'gsq', data: { type: 'eco', host: 'example.com/x' } }] }]
  assert.deepEqual(servers.getServers(areas), [])
})

test('shapeResult cuts huge results down to the size limit', () => {
  const server = servers.getServer({ type: 'minecraft', host: 'h' })
  const players = Array.from({ length: 20000 }, (_, i) => ({ name: `player${i}`, raw: { pad: 'x'.repeat(50) } }))
  const result = servers.shapeResult(server, { name: 'N'.repeat(5000), numplayers: 20000, maxplayers: 30000, players, raw: { big: 'y'.repeat(200000) } }, null, 1)

  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= servers.MAX_RESULT_SIZE)
  assert.equal(result.truncated, true)
  assert.equal(result.raw, undefined)
  assert.equal(result.name.length, servers.MAX_TEXT)
  assert.equal(result.numplayers, 20000)
  assert.ok(result.players.length > 100)
  assert.equal(result.players[0].name, 'player0')
  assert.equal(result.players[0].raw, undefined)
})

test('shapeResult drops what is nested too deep', () => {
  // About 25 KB, but printed with indents it would be hundreds of megabytes.
  const nested = JSON.parse('{"a":'.repeat(3500) + '1' + '}'.repeat(3500))
  const server = servers.getServer({ type: 'minecraft', host: 'h' })
  const state = { name: 'Test', map: nested, players: [{ name: 'Bob', raw: nested }], raw: { nested, list: [1, null, { b: 2 }] } }
  const result = servers.shapeResult(server, state, null, 1)

  assert.ok(JSON.stringify(result, null, 4).length < 10000)
  assert.equal(result.players[0].name, 'Bob')
  assert.deepEqual(result.raw.list, [1, null, { b: 2 }])
})

test('shapeResult leaves normal results alone', () => {
  const server = servers.getServer({ type: 'minecraft', host: 'h' })
  const state = { name: 'Test', numplayers: 1, maxplayers: 4, players: [{ name: 'Bob', raw: {} }], raw: { a: 1 } }
  const result = servers.shapeResult(server, state, null, 1)
  assert.equal(result.truncated, undefined)
  assert.deepEqual(result.raw, { a: 1 })
  assert.deepEqual(result.players, state.players)
})

test('shapeError keeps a short message', () => {
  assert.equal(servers.shapeError(new Error('e'.repeat(5000)), 1).message.length, servers.MAX_TEXT)
  assert.equal(servers.shapeError('plain', 1).message, 'plain')
})
