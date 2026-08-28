import crypto from 'node:crypto'
import { TextDecoder } from 'node:util'

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD_BYTES = 16 * 1024
const MAX_BUFFERED_BYTES = 64 * 1024
const MAX_PENDING_WRITE_BYTES = 256 * 1024
const HEARTBEAT_INTERVAL_MS = 15_000
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

class WebSocketProtocolError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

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
    const reservedBits = first & 0x70
    const opcode = first & 0x0f
    const masked = (second & 0x80) !== 0
    let length = second & 0x7f
    let headerLength = 2

    if (reservedBits !== 0) throw new WebSocketProtocolError(1002, 'Reserved WebSocket bits are not supported')
    if (![0x1, 0x2, 0x8, 0x9, 0xA].includes(opcode)) {
      throw new WebSocketProtocolError(1002, 'Unsupported WebSocket opcode')
    }
    if (!fin) throw new WebSocketProtocolError(1002, 'Fragmented WebSocket messages are not supported')
    if (!masked) throw new WebSocketProtocolError(1002, 'Client WebSocket frames must be masked')
    if (opcode >= 0x8 && length > 125) {
      throw new WebSocketProtocolError(1002, 'Invalid WebSocket control frame')
    }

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

    if (length > MAX_PAYLOAD_BYTES) {
      throw new WebSocketProtocolError(1009, 'Message too large')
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
    this.pendingMessages = []
    this.awaitingPong = false
    this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref?.()

    socket.on('data', chunk => this.handleData(chunk))
    socket.on('close', () => this.handleClose())
    socket.on('error', () => this.handleClose())

    if (head.length > 0) this.processBuffer()
  }

  onMessage(handler) {
    this.messageHandlers.add(handler)
    if (this.pendingMessages.length > 0) {
      const pending = this.pendingMessages.splice(0)
      pending.forEach(message => handler(message))
    }
  }

  onClose(handler) {
    this.closeHandlers.add(handler)
  }

  send(data) {
    if (this.closed || !this.socket.writable) return false
    const isSnapshot = data && typeof data === 'object' && data.type === 'game_state'
    if (isSnapshot && this.socket.writableNeedDrain) return false
    if (this.socket.writableLength > MAX_PENDING_WRITE_BYTES) {
      this.close(1008, 'Client is not reading messages')
      return false
    }
    const payload = typeof data === 'string' ? data : JSON.stringify(data)
    return this.socket.write(encodeFrame(payload))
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
    if (this.buffer.length + chunk.length > MAX_BUFFERED_BYTES) {
      this.close(1009, 'Too much buffered data')
      return
    }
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
          const message = utf8Decoder.decode(frame.payload)
          if (this.messageHandlers.size === 0) this.pendingMessages.push(message)
          else this.messageHandlers.forEach(handler => handler(message))
        } else if (frame.opcode === 0x2) {
          this.close(1003, 'Binary messages are not supported')
          return
        } else if (frame.opcode === 0x8) {
          if (frame.payload.length === 1) {
            throw new WebSocketProtocolError(1002, 'Invalid close payload')
          }
          if (frame.payload.length > 2) utf8Decoder.decode(frame.payload.subarray(2))
          this.close()
          return
        } else if (frame.opcode === 0x9) {
          this.socket.write(encodeFrame(frame.payload, 0xA))
        } else if (frame.opcode === 0xA) {
          this.awaitingPong = false
        }
      }
    } catch (error) {
      this.close(error instanceof WebSocketProtocolError ? error.code : 1002,
        error instanceof WebSocketProtocolError ? error.message : 'Invalid WebSocket frame')
    }
  }

  handleClose() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.heartbeatTimer)
    this.closeHandlers.forEach(handler => handler())
    this.messageHandlers.clear()
    this.closeHandlers.clear()
    this.pendingMessages = []
  }

  heartbeat() {
    if (this.closed || !this.socket.writable) return
    if (this.awaitingPong) {
      this.close(1001, 'Heartbeat timeout')
      return
    }
    this.awaitingPong = true
    this.socket.write(encodeFrame(String(Date.now()), 0x9))
  }
}

function acceptWebSocket(request, socket, head = Buffer.alloc(0)) {
  const key = request.headers['sec-websocket-key']
  const upgrade = request.headers.upgrade?.toLowerCase()
  const connection = request.headers.connection?.toLowerCase() || ''
  const version = request.headers['sec-websocket-version']
  const origin = request.headers.origin
  const host = request.headers.host

  let validOrigin = false
  try {
    validOrigin = Boolean(origin && host && new URL(origin).host === host)
  } catch {
    validOrigin = false
  }

  let validKey = false
  try {
    validKey = typeof key === 'string' && Buffer.from(key, 'base64').length === 16
  } catch {
    validKey = false
  }

  if (request.method !== 'GET' || upgrade !== 'websocket' || !connection.split(/\s*,\s*/).includes('upgrade') || version !== '13' || !validKey) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return null
  }

  if (!validOrigin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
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
