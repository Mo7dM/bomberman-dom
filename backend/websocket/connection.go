package websocket

import (
	"crypto/sha1"
	"encoding/base64"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

const (
	websocketGUID        = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	maxPayloadBytes      = 16 * 1024
	maxBufferedBytes     = 64 * 1024
	maxPendingWriteBytes = 256 * 1024
	heartbeatInterval    = 15 * time.Second
	writeQueueCapacity   = 256
)

// Connection is one accepted, upgraded WebSocket connection. Node's version
// of this used non-blocking streams with writableNeedDrain/writableLength as
// backpressure signals; net.Conn.Write blocks instead, so a slow reader here
// would stall this goroutine forever. Every write goes through a buffered
// channel drained by its own goroutine, and PendingBytes() tracks queued but
// unwritten bytes as the equivalent backpressure signal.
type Connection struct {
	conn net.Conn

	mu              sync.Mutex
	closed          bool
	messageHandler  func(string)
	closeHandlers   []func()
	pendingMessages []string
	awaitingPong    atomic.Bool

	pendingBytes int64
	writeQueue   chan []byte
	writeDone    chan struct{}
}

func newConnection(conn net.Conn, initial []byte) *Connection {
	c := &Connection{
		conn:       conn,
		writeQueue: make(chan []byte, writeQueueCapacity),
		writeDone:  make(chan struct{}),
	}

	go c.writeLoop()
	go c.readLoop(initial)
	go c.heartbeatLoop()

	return c
}

// OnMessage registers the handler that receives every decoded text message.
// Any messages that arrived before a handler was attached (buffered during
// the initial handshake read) are replayed immediately.
func (c *Connection) OnMessage(handler func(string)) {
	c.mu.Lock()
	c.messageHandler = handler
	pending := c.pendingMessages
	c.pendingMessages = nil
	c.mu.Unlock()

	for _, message := range pending {
		handler(message)
	}
}

// OnClose registers a handler invoked exactly once when the connection ends.
func (c *Connection) OnClose(handler func()) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		handler()
		return
	}
	c.closeHandlers = append(c.closeHandlers, handler)
	c.mu.Unlock()
}

// Send encodes data as a JSON text frame (unless it's already a string) and
// queues it for delivery. A snapshot ("game_state") message is dropped
// outright if the connection already has unflushed data queued, since a
// fresher snapshot is always coming next tick. Any message is refused, and
// the connection is force-closed, once the backlog crosses
// maxPendingWriteBytes — the client is not reading fast enough.
func (c *Connection) Send(messageType string, data []byte) bool {
	c.mu.Lock()
	closed := c.closed
	c.mu.Unlock()
	if closed {
		return false
	}

	backlog := atomic.LoadInt64(&c.pendingBytes)
	if messageType == "game_state" && backlog > 0 {
		return false
	}
	if backlog > maxPendingWriteBytes {
		c.Close(1008, "Client is not reading messages")
		return false
	}

	frame := EncodeFrame(data, OpcodeText)
	atomic.AddInt64(&c.pendingBytes, int64(len(frame)))

	select {
	case c.writeQueue <- frame:
		return true
	default:
		// The queue itself is full even though our byte-based backlog
		// check passed (many tiny messages) — treat it the same as
		// crossing the hard limit rather than blocking this caller.
		atomic.AddInt64(&c.pendingBytes, -int64(len(frame)))
		c.Close(1008, "Client is not reading messages")
		return false
	}
}

// Close sends a close frame (best effort) and tears the connection down.
func (c *Connection) Close(code int, reason string) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	handlers := c.closeHandlers
	c.closeHandlers = nil
	c.mu.Unlock()

	reasonBytes := []byte(reason)
	if len(reasonBytes) > 123 {
		reasonBytes = reasonBytes[:123]
	}
	payload := make([]byte, 2+len(reasonBytes))
	payload[0] = byte(code >> 8)
	payload[1] = byte(code)
	copy(payload[2:], reasonBytes)

	_, _ = c.conn.Write(EncodeFrame(payload, OpcodeClose))
	_ = c.conn.Close()
	close(c.writeDone)

	for _, handler := range handlers {
		handler()
	}
}

func (c *Connection) writeLoop() {
	for {
		select {
		case frame := <-c.writeQueue:
			_, err := c.conn.Write(frame)
			atomic.AddInt64(&c.pendingBytes, -int64(len(frame)))
			if err != nil {
				c.Close(1006, "Write failed")
				return
			}
		case <-c.writeDone:
			return
		}
	}
}

func (c *Connection) readLoop(initial []byte) {
	buffer := initial
	readBuf := make([]byte, 4096)

	if len(buffer) > 0 {
		if !c.processBuffer(&buffer) {
			return
		}
	}

	for {
		n, err := c.conn.Read(readBuf)
		if n > 0 {
			if len(buffer)+n > maxBufferedBytes {
				c.Close(1009, "Too much buffered data")
				return
			}
			buffer = append(buffer, readBuf[:n]...)
			if !c.processBuffer(&buffer) {
				return
			}
		}
		if err != nil {
			c.Close(1006, "Connection reset")
			return
		}
	}
}

// processBuffer decodes and dispatches every complete frame currently in
// *buffer, leaving any trailing partial frame in place. It returns false if
// the connection was closed while processing (caller should stop reading).
func (c *Connection) processBuffer(buffer *[]byte) bool {
	frames, remaining, err := DecodeFrames(*buffer, maxPayloadBytes)
	*buffer = remaining
	if err != nil {
		code := 1002
		message := "Invalid WebSocket frame"
		if protocolErr, ok := err.(*ProtocolError); ok {
			code = protocolErr.Code
			message = protocolErr.Message
		}
		c.Close(code, message)
		return false
	}

	for _, frame := range frames {
		switch frame.Opcode {
		case OpcodeText:
			c.dispatchMessage(string(frame.Payload))
		case OpcodeBinary:
			c.Close(1003, "Binary messages are not supported")
			return false
		case OpcodeClose:
			if len(frame.Payload) == 1 {
				c.Close(1002, "Invalid close payload")
				return false
			}
			c.Close(1000, "")
			return false
		case OpcodePing:
			c.mu.Lock()
			alreadyClosed := c.closed
			c.mu.Unlock()
			if !alreadyClosed {
				select {
				case c.writeQueue <- EncodeFrame(frame.Payload, OpcodePong):
				default:
				}
			}
		case OpcodePong:
			c.awaitingPong.Store(false)
		}
	}
	return true
}

func (c *Connection) dispatchMessage(message string) {
	c.mu.Lock()
	handler := c.messageHandler
	if handler == nil {
		c.pendingMessages = append(c.pendingMessages, message)
	}
	c.mu.Unlock()

	if handler != nil {
		handler(message)
	}
}

func (c *Connection) heartbeatLoop() {
	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			c.mu.Lock()
			closed := c.closed
			c.mu.Unlock()
			if closed {
				return
			}
			if c.awaitingPong.Load() {
				c.Close(1001, "Heartbeat timeout")
				return
			}
			c.awaitingPong.Store(true)
			select {
			case c.writeQueue <- EncodeFrame([]byte(time.Now().String()), OpcodePing):
			default:
			}
		case <-c.writeDone:
			return
		}
	}
}

// Accept performs the RFC 6455 handshake for an HTTP request already
// confirmed to be a same-origin, version-13 WebSocket upgrade, then hijacks
// the underlying TCP connection. On any validation failure it writes the
// appropriate HTTP error response and returns a nil Connection.
func Accept(w http.ResponseWriter, r *http.Request) *Connection {
	key := r.Header.Get("Sec-WebSocket-Key")
	upgrade := r.Header.Get("Upgrade")
	connectionHeader := r.Header.Get("Connection")
	version := r.Header.Get("Sec-WebSocket-Version")
	origin := r.Header.Get("Origin")

	validKey := false
	if decoded, err := base64.StdEncoding.DecodeString(key); err == nil {
		validKey = len(decoded) == 16
	}

	if r.Method != http.MethodGet ||
		!equalFoldASCII(upgrade, "websocket") ||
		!containsToken(connectionHeader, "upgrade") ||
		version != "13" ||
		!validKey {
		http.Error(w, "Bad Request", http.StatusBadRequest)
		return nil
	}

	if !sameOrigin(origin, r.Host) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return nil
	}

	hijacker, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "Upgrade not supported", http.StatusInternalServerError)
		return nil
	}

	conn, rw, err := hijacker.Hijack()
	if err != nil {
		return nil
	}

	accept := computeAcceptKey(key)
	response := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"

	if _, err := rw.WriteString(response); err != nil {
		_ = conn.Close()
		return nil
	}
	if err := rw.Flush(); err != nil {
		_ = conn.Close()
		return nil
	}

	// The hijacked bufio.Reader may already hold bytes the client sent
	// immediately after the upgrade request, before we finished reading
	// headers. Drain them as the initial buffer, exactly like Node's
	// `head` parameter on the 'upgrade' event.
	var initial []byte
	if buffered := rw.Reader.Buffered(); buffered > 0 {
		initial = make([]byte, buffered)
		_, _ = rw.Reader.Read(initial)
	}

	return newConnection(conn, initial)
}

func computeAcceptKey(key string) string {
	hash := sha1.Sum([]byte(key + websocketGUID))
	return base64.StdEncoding.EncodeToString(hash[:])
}

func sameOrigin(origin, host string) bool {
	if origin == "" || host == "" {
		return false
	}
	// Origin is "scheme://host[:port]"; compare only the host[:port] part.
	idx := -1
	for i := 0; i+2 < len(origin); i++ {
		if origin[i] == ':' && origin[i+1] == '/' && origin[i+2] == '/' {
			idx = i + 3
			break
		}
	}
	if idx == -1 {
		return false
	}
	return origin[idx:] == host
}

func equalFoldASCII(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}

func containsToken(header, token string) bool {
	start := 0
	for i := 0; i <= len(header); i++ {
		if i == len(header) || header[i] == ',' {
			part := trimSpaceASCII(header[start:i])
			if equalFoldASCII(part, token) {
				return true
			}
			start = i + 1
		}
	}
	return false
}

func trimSpaceASCII(s string) string {
	start, end := 0, len(s)
	for start < end && (s[start] == ' ' || s[start] == '\t') {
		start++
	}
	for end > start && (s[end-1] == ' ' || s[end-1] == '\t') {
		end--
	}
	return s[start:end]
}
