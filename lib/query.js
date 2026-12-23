'use strict'

// Runs each game server query in its own short-lived child process
// (lib/query-process.js).
//
// The game server's reply is read and parsed there, not in NodeBB. A server
// that sends a huge reply, or one that is slow to parse, can't use up the
// forum's memory or make its pages wait: the child has its own memory limits
// (HEAP_MB and PROCESS_MB) and is stopped after DEADLINE. Only the trimmed
// result (at most MAX_RESULT_SIZE) comes back.
//
// Worker threads can't replace the process, because their memory limit doesn't
// hold: it is ignored when NodeBB runs with --max-old-space-size, and a large
// enough reply can still crash the whole process.

const path = require('path')
const { fork } = require('child_process')
const { MAX_RESULT_SIZE, shapeError } = require('./servers')

const SCRIPT = path.join(__dirname, 'query-process.js')

// GameDig normally gives up on its own within about 25 seconds, so this only
// stops a query that is stuck.
const DEADLINE = 30 * 1000

// The limit for JavaScript objects. A query normally needs 15 to 30 MB. Games
// that read a master server list need more, so this leaves room for that.
const HEAP_MB = 128

// The limit for everything together, checked by lib/query-watchdog.js. About 80 MB
// of it is Node.js itself.
const PROCESS_MB = 300

// How many servers are queried at the same time.
const CONCURRENCY = 4

// Text for the log can come from the game server.
const forLog = text => text && text.replace(/\p{Cc}+/gu, ' ').slice(0, 300)

const errorResult = message => JSON.stringify(shapeError(message, Date.now()))

// Queries a server and resolves with { result, failure, warning }. result is
// the JSON to store. failure is why the query failed, for the log. warning is a
// problem with the query process itself. It never rejects.
const queryServer = (server, { deadline = DEADLINE, heapMb = HEAP_MB, processMb = PROCESS_MB } = {}) => new Promise((resolve) => {
  let child
  let timer
  let stderr = ''
  let done = false

  const finish = (result, failure, warning) => {
    if (done) return
    done = true
    clearTimeout(timer)
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    resolve({ result, failure: forLog(failure), warning: forLog(warning) })
  }

  const failed = (reason, warning) => finish(errorResult('[[game-server-query:query-failed]]'), reason, warning)
  const notStarted = (err) => {
    const reason = `Could not start a query: ${err.message}`
    failed(reason, reason)
  }

  try {
    child = fork(SCRIPT, [], {
      // Don't pass on NodeBB's own flags, like --inspect or a larger memory limit.
      execArgv: [`--max-old-space-size=${heapMb}`],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
  } catch (err) {
    notStarted(err)
    return
  }

  // A process that can't be started (no free file handles or processes, or a
  // Node.js binary that was moved) can report more than one error. An 'error'
  // event without a listener would crash NodeBB, so this one always stays on.
  child.on('error', notStarted)

  timer = setTimeout(() => {
    finish(errorResult('[[game-server-query:too-slow]]'), `Stopped after ${deadline / 1000} seconds`)
  }, deadline)

  // Without free file handles the child has no streams and no send, only the
  // error event that follows.
  if (!child.stderr || !child.send) return

  // Kept only to tell when the process ran out of memory.
  child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-4096) })

  child.once('message', (message) => {
    const { result, failure, warning } = message || {}
    if (typeof result !== 'string' || Buffer.byteLength(result) > 2 * MAX_RESULT_SIZE) {
      failed('The query sent back an unexpected result')
      return
    }
    finish(result, failure, warning)
  })

  // Unlike 'exit', this waits for the rest of stderr.
  child.once('close', (code, signal) => {
    if (/out of memory/i.test(stderr)) {
      finish(errorResult('[[game-server-query:too-large]]'), 'Stopped because it used too much memory')
    } else {
      const reason = `A query stopped early (${signal || `exit code ${code}`})`
      const [error] = /^\w*Error\b.*$/m.exec(stderr) || []
      failed(reason, error && `${reason}: ${error.slice(0, 200)}`)
    }
  })

  const { type, host, port, port_query } = server
  child.send({ server: { type, host, port, port_query }, limits: { deadline, processMb } }, (err) => {
    if (err) notStarted(err)
  })
})

// Runs fn for every item, at most `limit` at a time.
const eachLimit = async (items, limit, fn) => {
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const item = items[next++]
      await fn(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
}

module.exports = {
  DEADLINE,
  HEAP_MB,
  PROCESS_MB,
  CONCURRENCY,
  queryServer,
  eachLimit,
}
