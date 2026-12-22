'use strict'

// Stops the query process when it uses too much memory or runs for too long.
//
// lib/query-process.js runs this in a thread of its own, because reading a huge
// reply can keep the main thread busy for as long as it takes. The memory limit
// that Node.js has (--max-old-space-size) is not enough either: it doesn't count
// buffers, and a few kilobytes of compressed data can fill gigabytes of those.

const { writeSync } = require('fs')
const { workerData } = require('worker_threads')

const CHECK_EVERY = 25

const stop = () => process.kill(process.pid, 'SIGKILL')

setInterval(() => {
  if (process.memoryUsage.rss() < workerData.processMb * 1024 * 1024) return
  // The same words that Node.js uses. lib/query.js looks for them.
  writeSync(2, 'process out of memory\n')
  stop()
}, CHECK_EVERY)

setTimeout(stop, workerData.deadline)
