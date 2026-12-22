'use strict'

const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const benchpress = require('benchpressjs')
const { games } = require('gamedig')
const query = require('../lib/query')
const { queryOptions, shapeResult, shapeError } = require('../lib/servers')

// Fake versions of the NodeBB modules the plugin loads with require.main.require.
const config = { runJobs: false }
const hash = {}
let areas = []
let queries = []
let answer = async () => ({ name: 'Test\nServer', numplayers: 1, maxplayers: 4, connect: 'h:7777', players: [{ name: '<b>Bob</b>' }] })

const stubs = {
  nconf: { get: key => config[key] },
  winston: { verbose () {}, error () {} },
  benchpressjs: benchpress,
  './src/database': {
    async setObjectField (key, field, value) { hash[field] = value },
    async getObjectField (key, field) { return hash[field] },
    async getObjectKeys () { return Object.keys(hash) },
    async deleteObjectFields (key, fields) { fields.forEach(field => delete hash[field]) },
  },
  './src/widgets/admin': { async getAreas () { return areas } },
}

// When this file is run on its own it is require.main, so its own requires
// still need to work.
const mainRequire = require.main.require.bind(require.main)
require.main.require = id => (id in stubs ? stubs[id] : mainRequire(id))

// Queries run in child processes with the real GameDig; test/query.test.js
// covers that. Here they run in this thread and answer with `answer`.
query.queryServer = async (server) => {
  const game = games[server.type]
  const options = queryOptions(server, game)
  queries.push(options)
  try {
    return { result: JSON.stringify(shapeResult(server, await answer(options), game, Date.now())) }
  } catch (err) {
    return { result: JSON.stringify(shapeError(err, Date.now())), failure: err.message }
  }
}

// NodeBB registers a tx helper that looks keys up in _i18n.
benchpress.registerHelper('tx', key => `(${key})`)

const app = {
  async renderAsync (name, data) {
    const source = fs.readFileSync(path.join(__dirname, '..', `${name}.tpl`), 'utf8')
    return benchpress.compileRender(source, data)
  },
}

const plugin = require('../index')
const { getServer } = require('../lib/servers')

const widget = data => ({ widget: 'gsq', data })
const render = async data => (await plugin.renderWidget(widget(data))).html.replace(/\s+/g, ' ').trim()

beforeEach(async () => {
  config.runJobs = false
  Object.keys(hash).forEach(key => delete hash[key])
  areas = []
  queries = []
  await plugin.load({ app })
})

test('a widget without a host renders as offline', async () => {
  assert.equal(await render({ type: 'minecraft' }), '<div class="text-break"> (game-server-query:offline) </div>')
})

test('a widget with an invalid host says so', async () => {
  assert.equal(await render({ type: 'eco', host: 'example.com/x', template: '{message}' }), 'The host must be a host name or IP address only, without a port, path or user name.')
})

test('custom templates get a readable name and message when offline', async () => {
  const template = '{name}|{message}'
  assert.equal(await render({ type: 'eco', template }), 'Server offline|No host information configured for this widget.')
  assert.equal(await render({ type: 'eco', host: 'h', template }), 'Server offline|Waiting for the first query.')

  // Uses the visitor's language, and English for strings it doesn't have.
  const res = { locals: { _i18n: { 'game-server-query': { waiting: 'Warten' } } } }
  const { html } = await plugin.renderWidget({ ...widget({ type: 'eco', host: 'h', template }), res })
  assert.equal(html, 'Server offline|Warten')
})

test('templates suggested by version 1.1 still show the address', async () => {
  const server = { type: 'minecraft', host: 'h' }
  areas = [{ location: 'sidebar', data: [widget(server)] }]
  await plugin._queryServers()
  assert.equal(await render({ ...server, template: '{query.host} {players.length}/{maxplayers}' }), 'h 1/4')
})

test('{players.length} is the player count, also without a full list of players', async () => {
  const server = { type: 'minecraft', host: 'h' }
  const store = state => { hash[getServer(server).key] = JSON.stringify({ ...state, queriedAt: Date.now() }) }

  store({ numplayers: 12, players: [{ name: 'Bob' }] })
  assert.equal(await render({ ...server, template: '{players.length} {{players.length}}' }), '12 12')
  // The list itself is still the list.
  store({ numplayers: 12, players: [] })
  assert.equal(await render({ ...server, template: '{{{ if players.length }}}list{{{ else }}}none{{{ end }}}' }), 'none')
})

test('{data} is the whole result as JSON', async () => {
  const server = { type: 'minecraft', host: 'h' }
  hash[getServer(server).key] = JSON.stringify({ name: 'A', raw: { b: 1 }, queriedAt: Date.now() })
  const html = await render({ ...server, template: '<pre>{data}</pre>' })
  const data = JSON.parse(html.replace(/<\/?pre>/g, '').replace(/&quot;/g, '"'))
  assert.equal(data.name, 'A')
  assert.deepEqual(data.raw, { b: 1 })
})

test('a template without any text is the default', async () => {
  assert.equal(await render({ type: 'minecraft', template: ' \n' }), await render({ type: 'minecraft' }))
})

test('a widget that no area has starts only one query', async () => {
  config.runJobs = true
  const getAreas = stubs['./src/widgets/admin'].getAreas
  const { now } = Date
  let runs = 0
  stubs['./src/widgets/admin'].getAreas = async () => { runs++; return [] }
  try {
    await plugin.load({ app })
    for (let i = 1; i <= 5; i++) {
      Date.now = () => now() + i * 10000
      await render({ type: 'minecraft', host: 'leftover' })
      await new Promise(resolve => setImmediate(resolve))
    }
  } finally {
    Date.now = now
    stubs['./src/widgets/admin'].getAreas = getAreas
    config.runJobs = false
    await plugin.load({ app })
  }
  // One when the plugin loads, and one for the widget.
  assert.equal(runs, 2)
})

test('error messages from a query are not translated', async () => {
  const server = { type: 'minecraft', host: 'down' }
  const message = 'x [[game-server-query:offline]]'
  hash[getServer(server).key] = JSON.stringify(shapeError(message, Date.now()))
  assert.match(await render({ ...server, template: '{message}' }), /^x .*game-server-query:offline/)
})

test('a widget with no result yet renders as offline', async () => {
  assert.equal(await render({ type: 'minecraft', host: 'h' }), '<div class="text-break"> (game-server-query:offline) </div>')
})

test('queryServers stores results for every server, once each', async () => {
  const server = { type: 'terrariatshock', host: 'h', port_query: '7900' }
  areas = [
    { location: 'sidebar', data: [widget(server), widget(server)] },
    { location: 'drafts', data: [widget({ type: 'minecraft', host: 'draft' })] },
  ]

  await plugin._queryServers()

  assert.deepEqual(queries, [{ type: 'terrariatshock', host: 'h', maxRetries: 2, port: 7900, givenPortOnly: true }])
  assert.equal(await render(server), '<div class="text-break"> (game-server-query:name): Test Server<br> (game-server-query:address): h:7777<br> (game-server-query:players): 1/4 </div>')
})

test('a slow server does not hold up the results of the others', async () => {
  const [slow, fast] = [{ type: 'minecraft', host: 'slow' }, { type: 'minecraft', host: 'fast' }]
  areas = [{ location: 'sidebar', data: [widget(slow), widget(fast)] }]
  const online = answer
  let finish
  answer = options => (options.host === 'slow' ? new Promise((resolve) => { finish = resolve }) : online())

  const done = plugin._queryServers()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.match(await render(fast), /Test Server/)
  assert.equal(await render(slow), '<div class="text-break"> (game-server-query:offline) </div>')

  finish(await online())
  await done
  answer = online
  assert.match(await render(slow), /Test Server/)
})

test('failed queries are stored with their message', async () => {
  const server = { type: 'minecraft', host: 'down' }
  areas = [{ location: 'sidebar', data: [widget(server)] }]
  answer = async () => { throw new Error('Failed all 2 attempts') }

  await plugin._queryServers()

  const stored = JSON.parse(hash[getServer(server).key])
  assert.equal(stored.error, true)
  assert.equal(stored.message, 'Failed all 2 attempts')
  assert.equal(await render(server), '<div class="text-break"> (game-server-query:offline) </div>')
  assert.match(await render({ ...server, template: '{message}' }), /Failed all 2 attempts/)

  answer = async () => ({ name: 'Test\nServer', numplayers: 1, maxplayers: 4, connect: 'h:1', players: [{ name: '<b>Bob</b>' }] })
})

test('results of servers no widget uses are removed', async () => {
  hash.old = '{"name":"Error"}'
  areas = [{ location: 'sidebar', data: [widget({ type: 'minecraft', host: 'h' })] }]

  await plugin._queryServers()

  assert.deepEqual(Object.keys(hash), [getServer({ type: 'minecraft', host: 'h' }).key])
})

test('custom templates escape values from the server', async () => {
  const server = { type: 'minecraft', host: 'h' }
  areas = [{ location: 'sidebar', data: [widget(server)] }]
  await plugin._queryServers()

  const html = await render({ ...server, template: '{{{ each players }}}<i>{players.name}</i>{{{ end }}}' })
  assert.equal(html, '<i>&lt;b&gt;Bob&lt;/b&gt;</i>')
})

test('only the process that runs jobs queries on load', async () => {
  areas = [{ location: 'sidebar', data: [widget({ type: 'minecraft', host: 'h' })] }]

  config.runJobs = false
  await plugin.load({ app })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(queries.length, 0)

  config.runJobs = true
  await plugin.load({ app })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(queries.length, 1)

  config.runJobs = false
  await plugin.load({ app })
})

test('getWidgets adds the widget with its form', async () => {
  const widgets = await plugin.getWidgets([])
  assert.equal(widgets.length, 1)
  assert.equal(widgets[0].widget, 'gsq')
  assert.match(widgets[0].content, /<option value="minecraft">/)
})

test('the form keeps the game types of old widgets', async () => {
  areas = [
    { location: 'sidebar', data: [widget({ type: 'tf2', host: 'h' }), widget({ type: 'minecraft', host: 'h' })] },
    { location: 'drafts', data: [widget({ type: '"gone"', host: 'h' }), { widget: 'html', data: { type: 'other' } }] },
  ]
  const [{ content }] = await plugin.getWidgets([])

  assert.match(content, /<option value="tf2">Team Fortress 2 \(valve, tf2\)</)
  assert.match(content, /<option value="&quot;gone&quot;">&quot;gone&quot; \(\(game-server-query:unsupported\)\)</)
  assert.equal(content.match(/<option value="minecraft">/g).length, 1)
  assert.doesNotMatch(content, /value="other"/)
})

test('the form only has games that can be queried, but keeps saved ones', async () => {
  const [{ content: empty }] = await plugin.getWidgets([])
  assert.doesNotMatch(empty, /value="(discord|palworld|gta5am|geneshift)"/)

  areas = [{ location: 'sidebar', data: [widget({ type: 'palworld', host: 'h' }), widget({ type: 'minecraftpe', host: 'h' })] }]
  const [{ content }] = await plugin.getWidgets([])
  assert.match(content, /<option value="palworld">Palworld \(\(game-server-query:unsupported\)\)</)
  assert.match(content, /<option value="minecraftpe">Minecraft: Bedrock Edition \(minecraft, minecraftpe\)</)
  assert.doesNotMatch(content, /value="discord"/)
})

test('the port fields keep whatever was saved', async () => {
  // A number field drops values like "27015 ", and changes when the page is
  // scrolled with the pointer over it. A maximum length cuts off a port that is
  // pasted with a space in front.
  const [{ content }] = await plugin.getWidgets([])
  assert.doesNotMatch(content, /type="number"|maxlength/)
})

test('the game list is sorted by name and escaped', async () => {
  const [{ content }] = await plugin.getWidgets([])
  const names = [...content.matchAll(/<option value="[^"]+">([^<]*) \(/g)].map(match => match[1])

  assert.ok(names.length > 100)
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')))
  assert.ok(names.includes('Hidden &amp; Dangerous 2'))
})

test('every translation key used has an English string', () => {
  const strings = require('../languages/en-GB/game-server-query.json')
  const sources = ['index.js', 'lib/servers.js', 'lib/query.js', 'lib/query-game.js', 'gsqwidget.tpl', 'admin/gsqwidgetedit.tpl']
    .map(file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8'))
    .join('\n')
  const keys = [...sources.matchAll(/game-server-query:([\w-]+)/g)].map(match => match[1])

  assert.ok(keys.length > 10)
  assert.deepEqual(keys.filter(key => !strings[key]), [])
})
