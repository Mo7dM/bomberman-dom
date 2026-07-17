import crypto from 'node:crypto'

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function encodeFrame(payload, opcode = 0x1) {
  const body = Buffer.from(payload)
  let header

  if (body.length < 126) {
    header = Buffer.allocUnsafe(2)
    header[1] = body.length
  } else if (body.length <= 0xffff) {
    header = Buffer.allocUnsafe(4)
    header[1] = 126
    header.writeUInt16BE(body.length, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(body.length), 2)
  }

  header[0] = 0x80 | opcode
  return Buffer.concat([header, body])
}

function decodeFrames(buffer) {
  const frames = []
  let offset = 0

  while (buffer.length - offset >= 2) {
    const first = buffer[offset]
    const second = buffer[offset + 1]
    const fin = (first & 0x80) !== 0
    const opcode = first & 0x0f
    const masked = (second & 0x80) !== 0
    let length = second & 0x7f
    let headerLength = 2

    if (!fin) throw new Error('Fragmented WebSocket messages are not supported')
    if (!masked) throw new Error('Client WebSocket frames must be masked')

    if (length === 126) {
      if (buffer.length - offset < 4) break
      length = buffer.readUInt16BE(offset + 2)
      headerLength = 4
    } else if (length === 127) {
      if (buffer.length - offset < 10) break
      const largeLength = buffer.readBigUInt64BE(offset + 2)
      if (largeLength > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('WebSocket frame is too large')
      }
      length = Number(largeLength)
      headerLength = 10
    }

    const frameLength = headerLength + 4 + length
    if (buffer.length - offset < frameLength) break

    const maskOffset = offset + headerLength
    const payloadOffset = maskOffset + 4
    const mask = buffer.subarray(maskOffset, payloadOffset)
    const payload = Buffer.allocUnsafe(length)

    for (let index = 0; index < length; index += 1) {
      payload[index] = buffer[payloadOffset + index] ^ mask[index % 4]
    }

    frames.push({ opcode, payload })
    offset += frameLength
  }

  return { frames, remaining: buffer.subarray(offset) }
}

class WebSocketConnection {
  constructor(socket, head = Buffer.alloc(0)) {
    this.socket = socket
    this.buffer = head
    this.closed = false
    this.messageHandlers = new Set()
    this.closeHandlers = new Set()

    socket.on('data', chunk => this.handleData(chunk))
    socket.on('close', () => this.handleClose())
    socket.on('error', () => this.handleClose())

    if (head.length > 0) this.processBuffer()
  }

  onMessage(handler) {
    this.messageHandlers.add(handler)
  }

  onClose(handler) {
    this.closeHandlers.add(handler)
  }

  send(data) {
    if (this.closed || !this.socket.writable) return
    const payload = typeof data === 'string' ? data : JSON.stringify(data)
    this.socket.write(encodeFrame(payload))
  }

  close(code = 1000, reason = '') {
    if (this.closed) return
    const reasonBuffer = Buffer.from(reason).subarray(0, 123)
    const payload = Buffer.allocUnsafe(2 + reasonBuffer.length)
    payload.writeUInt16BE(code, 0)
    reasonBuffer.copy(payload, 2)
    this.socket.end(encodeFrame(payload, 0x8))
    this.handleClose()
  }

  handleData(chunk) {
    if (this.closed) return
    this.buffer = Buffer.concat([this.buffer, chunk])
    this.processBuffer()
  }

  processBuffer() {
    try {
      const decoded = decodeFrames(this.buffer)
      this.buffer = decoded.remaining

      for (const frame of decoded.frames) {
        if (frame.payload.length > 16 * 1024) {
          this.close(1009, 'Message too large')
          return
        }

        if (frame.opcode === 0x1) {
          const message = frame.payload.toString('utf8')
          this.messageHandlers.forEach(handler => handler(message))
        } else if (frame.opcode === 0x8) {
          this.close()
        } else if (frame.opcode === 0x9) {
          this.socket.write(encodeFrame(frame.payload, 0xA))
        }
      }
    } catch {
      this.close(1002, 'Invalid WebSocket frame')
    }
  }

  handleClose() {
    if (this.closed) return
    this.closed = true
    this.closeHandlers.forEach(handler => handler())
    this.messageHandlers.clear()
    this.closeHandlers.clear()
  }
}

function acceptWebSocket(request, socket, head = Buffer.alloc(0)) {
  const key = request.headers['sec-websocket-key']
  const upgrade = request.headers.upgrade?.toLowerCase()

  if (upgrade !== 'websocket' || !key) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return null
  }

  const accept = crypto
    .createHash('sha1')
    .update(key + WEBSOCKET_GUID)
    .digest('base64')

  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n'
  ].join('\r\n'))

  return new WebSocketConnection(socket, head)
}

export { acceptWebSocket }
