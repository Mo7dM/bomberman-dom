package lobby

import (
	"crypto/rand"
	"fmt"
	"strings"
)

// cleanChat strips control characters, trims whitespace, and caps length at
// 240 characters — matching the client's own chat input maxlength.
func cleanChat(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r <= 0x1f || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	trimmed := strings.TrimSpace(b.String())
	runes := []rune(trimmed)
	if len(runes) > 240 {
		runes = runes[:240]
	}
	return string(runes)
}

func randomID() string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	buf[6] = (buf[6] & 0x0f) | 0x40
	buf[8] = (buf[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", buf[0:4], buf[4:6], buf[6:8], buf[8:10], buf[10:16])
}

// ChatMessage is the wire-format entry stored in history and broadcast in a
// "chat" message, matching game/client/components/chat.js's expectations.
type ChatMessage struct {
	ID        string  `json:"id"`
	Kind      string  `json:"kind"`
	PlayerID  string  `json:"playerId,omitempty"`
	Nickname  string  `json:"nickname,omitempty"`
	Text      string  `json:"text"`
	Timestamp float64 `json:"timestamp"`
}

// ChatLog keeps the last 50 messages for late-joining players and stamps
// new ones with an id and timestamp.
type ChatLog struct {
	now     func() float64
	history []ChatMessage
}

func newChatLog(now func() float64) *ChatLog {
	return &ChatLog{now: now}
}

func (c *ChatLog) createPlayerMessage(playerID, nickname, text string) ChatMessage {
	return ChatMessage{ID: randomID(), Kind: "player", PlayerID: playerID, Nickname: nickname, Text: text, Timestamp: c.now()}
}

func (c *ChatLog) createSystemMessage(text string) ChatMessage {
	return ChatMessage{ID: randomID(), Kind: "system", Text: text, Timestamp: c.now()}
}

func (c *ChatLog) remember(message ChatMessage) {
	c.history = append(c.history, message)
	if len(c.history) > 50 {
		c.history = c.history[len(c.history)-50:]
	}
}

func (c *ChatLog) clear() {
	c.history = nil
}
