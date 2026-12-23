'use strict'

// Loaded into the query process with NODE_OPTIONS=--require, so the tests don't
// need real DNS records.

const dns = require('dns')

const SRV = {
  '_minecraft._tcp.srv.test': [
    { name: 'backup.test', port: 1, priority: 10, weight: 5 },
    { name: 'mc.test', port: Number(process.env.FAKE_SRV_PORT), priority: 0, weight: 5 },
  ],
  // There is no server, written as "." in the record.
  '_minecraft._tcp.none.test': [{ name: '', port: Number(process.env.FAKE_SRV_PORT), priority: 0, weight: 0 }],
}

const notFound = name => Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: 'ENOTFOUND' })

dns.promises.Resolver.prototype.resolveSrv = async (name) => {
  if (!SRV[name]) throw notFound(name)
  return SRV[name]
}

const { lookup } = dns.promises
dns.promises.lookup = async (name, ...args) => {
  if (name === 'mc.test' || name === 'plain.test') return { address: '127.0.0.1', family: 4 }
  // What Node.js does for an empty name.
  if (!name) return { address: null, family: 4 }
  // srv.test itself is a web server, as it often is.
  if (name === 'srv.test' || name === 'none.test') return { address: '127.0.0.2', family: 4 }
  // A host with both kinds of address, on a system that prefers IPv6.
  if (name === 'dual.test') {
    return dns.getDefaultResultOrder() === 'ipv4first' ? { address: '127.0.0.1', family: 4 } : { address: '::1', family: 6 }
  }
  return lookup(name, ...args)
}
