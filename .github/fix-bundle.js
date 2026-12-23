'use strict'

// GameDig 5.3.3 asks for exactly fast-xml-parser 5.8.0, which has known
// vulnerabilities. npm ignores the "overrides" of a plugin when a forum installs
// it, so the package brings its own GameDig ("bundleDependencies") with a fixed
// parser. This makes the bundled GameDig ask for that version too. Without it,
// `npm ci` fails on the forum because the versions don't match.
//
// Runs after `npm install` in this repository, not when a forum installs the
// plugin. Once GameDig asks for a fixed version itself, remove this file,
// check-bundle.js, and "bundleDependencies", "overrides" and "prepare" in package.json.

const fs = require('fs')
const path = require('path')
const { overrides } = require('../package.json')

const file = path.join(__dirname, '../node_modules/gamedig/package.json')

// There is nothing to change before the dependencies are installed.
if (fs.existsSync(file)) {
  const gamedig = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const [name, range] of Object.entries(overrides)) {
    if (gamedig.dependencies[name]) gamedig.dependencies[name] = range
  }
  fs.writeFileSync(file, `${JSON.stringify(gamedig, null, 4)}\n`)
}
