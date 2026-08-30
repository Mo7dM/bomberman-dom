// Package websocket implements a dependency-free RFC 6455 WebSocket server:
// handshake, frame encoding/decoding, heartbeat, and backpressure protection.
package websocket

import "encoding/binary"

const (
	OpcodeText   byte = 0x1
	OpcodeBinary byte = 0x2
	OpcodeClose  byte = 0x8
	OpcodePing   byte = 0x9
	OpcodePong   byte = 0xA
)

// ProtocolError carries the WebSocket close code that should be sent back
// to the client when a frame violates the protocol.
type ProtocolError struct {
	Code    int
	Message string
}

func (e *ProtocolError) Error() string { return e.Message }

func newProtocolError(code int, message string) *ProtocolError {
	return &ProtocolError{Code: code, Message: message}
}

// EncodeFrame builds a single unmasked server-to-client frame. Servers must
// never mask frames (RFC 6455 section 5.1).
func EncodeFrame(payload []byte, opcode byte) []byte {
	length := len(payload)
	var header []byte

	switch {
	case length < 126:
		header = make([]byte, 2)
		header[1] = byte(length)
	case length <= 0xffff:
		header = make([]byte, 4)
		header[1] = 126
		binary.BigEndian.PutUint16(header[2:], uint16(length))
	default:
		header = make([]byte, 10)
		header[1] = 127
		binary.BigEndian.PutUint64(header[2:], uint64(length))
	}

	header[0] = 0x80 | opcode
	return append(header, payload...)
}

// Frame is one decoded client-to-server WebSocket frame.
type Frame struct {
	Opcode  byte
	Payload []byte
}

func isSupportedOpcode(opcode byte) bool {
	switch opcode {
	case OpcodeText, OpcodeBinary, OpcodeClose, OpcodePing, OpcodePong:
		return true
	default:
		return false
	}
}

// DecodeFrames parses as many complete frames as are available in buffer and
// returns them along with the unconsumed remainder. Client frames must be
// masked and unfragmented; anything else is a ProtocolError.
func DecodeFrames(buffer []byte, maxPayloadBytes int) ([]Frame, []byte, error) {
	var frames []Frame
	offset := 0

	for len(buffer)-offset >= 2 {
		first := buffer[offset]
		second := buffer[offset+1]
		fin := first&0x80 != 0
		reservedBits := first & 0x70
		opcode := first & 0x0f
		masked := second&0x80 != 0
		length := int(second & 0x7f)
		headerLength := 2

		if reservedBits != 0 {
			return nil, nil, newProtocolError(1002, "Reserved WebSocket bits are not supported")
		}
		if !isSupportedOpcode(opcode) {
			return nil, nil, newProtocolError(1002, "Unsupported WebSocket opcode")
		}
		if !fin {
			return nil, nil, newProtocolError(1002, "Fragmented WebSocket messages are not supported")
		}
		if !masked {
			return nil, nil, newProtocolError(1002, "Client WebSocket frames must be masked")
		}
		if opcode >= 0x8 && length > 125 {
			return nil, nil, newProtocolError(1002, "Invalid WebSocket control frame")
		}

		if length == 126 {
			if len(buffer)-offset < 4 {
				break
			}
			length = int(binary.BigEndian.Uint16(buffer[offset+2:]))
			headerLength = 4
		} else if length == 127 {
			if len(buffer)-offset < 10 {
				break
			}
			largeLength := binary.BigEndian.Uint64(buffer[offset+2:])
			// Bound-check in uint64 space before converting to int: a
			// malicious length near 2^64-1 must never reach the int
			// conversion below, where it could wrap negative and defeat
			// every size check that follows.
			if largeLength > uint64(maxPayloadBytes) {
				return nil, nil, newProtocolError(1009, "Message too large")
			}
			length = int(largeLength)
			headerLength = 10
		}

		if length > maxPayloadBytes {
			return nil, nil, newProtocolError(1009, "Message too large")
		}

		frameLength := headerLength + 4 + length
		if len(buffer)-offset < frameLength {
			break
		}

		maskOffset := offset + headerLength
		payloadOffset := maskOffset + 4
		mask := buffer[maskOffset:payloadOffset]
		payload := make([]byte, length)

		for i := 0; i < length; i++ {
			payload[i] = buffer[payloadOffset+i] ^ mask[i%4]
		}

		frames = append(frames, Frame{Opcode: opcode, Payload: payload})
		offset += frameLength
	}

	return frames, buffer[offset:], nil
}
