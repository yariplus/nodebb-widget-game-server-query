'use strict'

// Queries one game server. lib/query.js starts this file as a short-lived child
// process for each query; see there for why.

const dns = require('dns')
const path = require('path')
const { createRequire } = require('module')
const { once } = require('events')
const { pathToFileURL } = require('url')
const { Worker } = require('worker_threads')
const { shapeError } = require('./servers')
const { queryGame, describe } = require('./query-game')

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

const run = async (server) => {
  let warning

  try {
    warning = await turnOffRedirects()
  } catch (err) {
    warning = `Could not turn off redirects for game server queries: ${err.message}`
  }

  try {
    const result = await queryGame(server, await import('gamedig'))
    return { result: JSON.stringify(result), warning }
  } catch (err) {
    return {
      result: JSON.stringify(shapeError(err, Date.now())),
      failure: describe(err),
      warning,
    }
  }
}

// Nobody is waiting for the result anymore if NodeBB stops.
process.once('disconnect', () => process.exit(0))

// The server to query arrives as the first message. GameDig can leave sockets
// open, so the process exits as soon as the result is sent.
process.once('message', async ({ server, limits }) => {
  const watchdog = new Worker(path.join(__dirname, 'query-watchdog.js'), { workerData: limits })
  await once(watchdog, 'online')

  const message = await run(server)
  process.send(message, () => process.exit(0))
})
