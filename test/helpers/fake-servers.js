'use strict'

// Small fake game servers on 127.0.0.1.

const dgram = require('dgram')
const net = require('net')

const text = value => Buffer.from(`${value}\0`)

// Calls onPacket with each packet and a function that answers it.
const udpServer = (onPacket, bindPort = 0) => new Promise((resolve, reject) => {
  const socket = dgram.createSocket('udp4')
  socket.once('error', reject)
  socket.on('message', (message, { address, port }) => onPacket(message, reply => socket.send(reply, port, address)))
  socket.bind(bindPort, '127.0.0.1', () => resolve({ port: socket.address().port, close: () => socket.close() }))
})

// A Source server. It doesn't answer the first `drop` packets, and reports
// `gamePort` as the port to connect to (its own port by default). It listens on
// any free port unless `port` is set.
const sourceServer = async ({ port = 0, gamePort, drop = 0, players = Buffer.from([0]) } = {}) => {
  const header = [255, 255, 255, 255]
  let received = 0

  const server = await udpServer((message, answer) => {
    received++
    if (received <= drop) return

    if (message[4] === 0x54) {
      const reported = Buffer.alloc(2)
      reported.writeUInt16LE(gamePort || server.port)
      answer(Buffer.concat([
        Buffer.from([...header, 0x49, 17]),
        text('Source server'), text('ctf_2fort'), text('tf'), text('Team Fortress'),
        Buffer.from([0xb8, 1, 3, 24, 0, 0x64, 0x6c, 0, 1]), text('1.0'), Buffer.from([0x80]), reported,
      ]))
    } else if (message[4] === 0x55) {
      answer(Buffer.concat([Buffer.from([...header, 0x44]), players]))
    }
  }, port)
  return server
}

// A San Andreas Multiplayer server that only answers the first request.
const sampServer = players => udpServer((message, answer) => {
  if (message[10] !== 0x69) return
  const field = value => Buffer.concat([Buffer.from([value.length, 0, 0, 0]), Buffer.from(value)])
  answer(Buffer.concat([message.subarray(0, 11), Buffer.from([0, players, 0, 50, 0]), field('SA-MP server'), field('mode'), field('en')]))
})

// A FiveM server that only answers over UDP.
const fivemServer = () => udpServer((message, answer) => answer(Buffer.from(
  '\xff\xff\xff\xffinfoResponse\n\\sv_maxclients\\48\\clients\\5\\hostname\\^1Red ^2City\\iv\\7', 'latin1'
)))

const tcpServer = onData => new Promise((resolve) => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', data => onData(socket, data))
  })
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }))
})

// The query port of a TeamSpeak 2 server.
const teamspeak2Server = () => {
  const replies = { sel: '[TS]', si: 'server_name=TeamSpeak 2 server\r\nserver_maxusers=16', pl: 'p_id\tnick\r\n1\t"Bob"', cl: 'id\tname\r\n1\t"Lobby"' }
  return tcpServer((socket, data) => socket.write(`${replies[data.toString().trim().split(' ')[0]]}\r\nOK\r\n`))
}

// The query port of a TeamSpeak 3 server with one user and one query client.
const teamspeak3Server = () => {
  const replies = {
    use: 'TS3\n\rWelcome',
    serverinfo: 'virtualserver_name=A\\p\\sB virtualserver_maxclients=32 virtualserver_clientsonline=2 virtualserver_queryclientsonline=1',
    clientlist: 'client_nickname=B\\po\\pb client_type=0|client_nickname=query client_type=1',
    channellist: 'cid=1',
  }
  return tcpServer((socket, data) => socket.write(`${replies[data.toString().trim().split(' ')[0]]}\n\rerror id=0 msg=ok\n\r`))
}

// The GTmurmur port of a Mumble server.
const mumbleServer = () => tcpServer(socket => socket.write(JSON.stringify({
  name: '',
  x_gtmurmur_connectport: 64738,
  root: { description: '', users: [{ name: 'Ann', comment: '' }], channels: [{ description: '', users: [{ name: 'Bob', comment: '' }], channels: [] }] },
})))

// A Minecraft Java Edition server that answers the status request. The last
// `split` bytes are sent on their own.
const minecraftServer = ({ players = { max: 20, online: 3 }, description = 'Minecraft server', split = 0 } = {}) => {
  const varint = value => Buffer.from(value < 128 ? [value] : [(value & 127) | 128, value >> 7])
  const status = Buffer.from(JSON.stringify({ version: { name: '1.21', protocol: 767 }, players, description }))
  const body = Buffer.concat([varint(0), varint(status.length), status])
  const reply = Buffer.concat([varint(body.length), body])
  return tcpServer((socket) => {
    socket.setNoDelay(true)
    socket.write(reply.subarray(0, reply.length - split))
    if (split) setTimeout(() => socket.write(reply.subarray(reply.length - split)), 100)
  })
}

// The other status protocol of a Minecraft server, on UDP (enable-query).
const minecraftQueryServer = (port, name) => udpServer((message, answer) => {
  const id = message.subarray(3, 7)
  if (message[2] === 9) {
    answer(Buffer.concat([Buffer.from([9]), id, text('0')]))
  } else {
    const values = { hostname: name, numplayers: 7, maxplayers: 50, hostport: 25570 }
    answer(Buffer.concat([
      Buffer.from([0]), id, Buffer.from('splitnum\0\x80\0', 'latin1'),
      ...Object.entries(values).flatMap(entry => entry.map(text)), Buffer.from([0]),
    ]))
  }
}, port)

module.exports = {
  sourceServer,
  sampServer,
  fivemServer,
  teamspeak2Server,
  teamspeak3Server,
  mumbleServer,
  minecraftServer,
  minecraftQueryServer,
}
