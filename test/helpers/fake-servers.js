'use strict'

// Small fake game servers on 127.0.0.1.

const dgram = require('dgram')
const net = require('net')

const text = value => Buffer.from(`${value}\0`)

// A Source server. It doesn't answer the first `drop` packets, and reports
// `gamePort` as the port to connect to (its own port by default).
const sourceServer = ({ gamePort, drop = 0 } = {}) => new Promise((resolve) => {
  const socket = dgram.createSocket('udp4')
  let received = 0

  socket.on('message', (message, { address, port }) => {
    received++
    if (received <= drop) return

    const header = [255, 255, 255, 255]
    if (message[4] === 0x54) {
      const reported = Buffer.alloc(2)
      reported.writeUInt16LE(gamePort || socket.address().port)
      socket.send(Buffer.concat([
        Buffer.from([...header, 0x49, 17]),
        text('Source server'), text('ctf_2fort'), text('tf'), text('Team Fortress'),
        Buffer.from([0xb8, 1, 3, 24, 0, 0x64, 0x6c, 0, 1]), text('1.0'), Buffer.from([0x80]), reported,
      ]), port, address)
    } else if (message[4] === 0x55) {
      socket.send(Buffer.from([...header, 0x44, 0]), port, address)
    }
  })

  socket.bind(0, '127.0.0.1', () => resolve({ port: socket.address().port, close: () => socket.close() }))
})

const tcpServer = onData => new Promise((resolve) => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', data => onData(socket, data))
  })
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }))
})

// The query port of a TeamSpeak 2 server.
const teamspeak2Server = () => {
  const replies = { sel: '[TS]', si: 'server_name=TeamSpeak 2 server', pl: 'p_id\tnick\r\n1\t"Bob"', cl: 'id\tname\r\n1\t"Lobby"' }
  return tcpServer((socket, data) => socket.write(`${replies[data.toString().trim().split(' ')[0]]}\r\nOK\r\n`))
}

// A Minecraft Java Edition server that answers the status request.
const minecraftServer = (players = { max: 20, online: 3 }) => {
  const varint = value => Buffer.from(value < 128 ? [value] : [(value & 127) | 128, value >> 7])
  const status = Buffer.from(JSON.stringify({
    version: { name: '1.21', protocol: 767 }, players, description: 'Minecraft server',
  }))
  const body = Buffer.concat([varint(0), varint(status.length), status])
  return tcpServer(socket => socket.write(Buffer.concat([varint(body.length), body])))
}

module.exports = { sourceServer, teamspeak2Server, minecraftServer }
