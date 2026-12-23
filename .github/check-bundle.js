'use strict'

// Checks that a forum that installs the npm package gets the bundled GameDig
// with the fixed fast-xml-parser (see fix-bundle.js). `npm pack` leaves the
// bundle out without an error if the dependencies aren't installed.
//
// To run it by hand, after `npm install`: node .github/check-bundle.js

const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const root = path.join(__dirname, '..')
const forum = fs.mkdtempSync(path.join(os.tmpdir(), 'check-bundle-'))
process.on('exit', () => fs.rmSync(forum, { recursive: true, force: true }))

const npm = (args, cwd = forum) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

npm(['pack', '--silent', '--ignore-scripts', '--pack-destination', forum], root)
const tarball = fs.readdirSync(forum).find(name => name.endsWith('.tgz'))
fs.writeFileSync(path.join(forum, 'package.json'), '{ "name": "forum", "version": "1.0.0" }')

// `npm ci` and `npm ls` fail if the bundled versions don't match each other.
npm(['install', '--no-audit', '--no-fund', `./${tarball}`])
npm(['ci', '--no-audit', '--no-fund'])
npm(['ls', '--all'])

const { packages } = JSON.parse(fs.readFileSync(path.join(forum, 'package-lock.json'), 'utf8'))
const find = name => Object.entries(packages).filter(([folder]) => folder.endsWith(`node_modules/${name}`))

for (const name of ['gamedig', 'fast-xml-parser']) {
  const found = find(name)
  if (found.length !== 1 || !found[0][1].inBundle) throw new Error(`The npm package doesn't have its own ${name}`)
  console.log(`${name} ${found[0][1].version} is bundled`)
}

const [[, { version }]] = find('fast-xml-parser')
const [major, minor, patch] = version.split('.').map(Number)
if (major !== 5 || minor < 12 || (minor === 12 && patch < 1)) throw new Error(`fast-xml-parser ${version} has known vulnerabilities`)
