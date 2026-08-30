// Package lobby manages nicknames, the waiting-room player counter and
// countdown, chat, and the handoff into a game.GameRoom once a match starts.
package lobby

import (
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"

	"bomberman-dom/backend/game"
)

// Conn is the subset of *websocket.Connection that Lobby depends on.
// Depending on this interface instead of the concrete type lets tests use a
// fast in-memory fake instead of a real TCP handshake.
type Conn interface {
	OnMessage(handler func(string))
	OnClose(handler func())
	Send(messageType string, data []byte) bool
	Close(code int, reason string)
}

const (
	MaxPlayers           = 4
	MinPlayers           = 2
	WaitDurationMs       = 20_000
	CountdownDurationMs  = 10_000
	MaxConnections       = 32
	JoinTimeoutMs        = 15_000
	MaxMessagesPerSecond = 120
)

var whitespaceRun = regexp.MustCompile(`\s+`)

func cleanNickname(value string) string {
	collapsed := whitespaceRun.ReplaceAllString(strings.TrimSpace(value), " ")
	runes := []rune(collapsed)
	if len(runes) > 16 {
		runes = runes[:16]
	}
	return string(runes)
}

// Session is one connected WebSocket client, joined or not.
type Session struct {
	ID                     string
	Connection             Conn
	Nickname               string
	Joined                 bool
	LastChatAt             float64
	MessageWindowStartedAt float64
	MessageCount           int
	JoinTimer              *time.Timer
}

type Options struct {
	Now           func() float64 // milliseconds; defaults to wall-clock time
	DisableTicker bool           // tests drive Tick()/Step() manually instead
}

type Lobby struct {
	mu sync.Mutex

	now func() float64

	sessions    map[string]*Session
	playerOrder []string // joined players, in join order

	phase               string // "waiting" | "countdown" | "started"
	deadline            *float64
	lastBroadcastSecond *int

	chatLog *ChatLog
	game    *game.GameRoom

	ticker     *time.Ticker
	tickerStop chan struct{}
	destroyed  bool
}

func nowMillis() float64 { return float64(time.Now().UnixNano()) / 1e6 }

func New(options Options) *Lobby {
	now := options.Now
	if now == nil {
		now = nowMillis
	}
	l := &Lobby{
		now:      now,
		sessions: make(map[string]*Session),
		phase:    "waiting",
		chatLog:  newChatLog(now),
	}
	if !options.DisableTicker {
		ticker := time.NewTicker(250 * time.Millisecond)
		stop := make(chan struct{})
		l.ticker = ticker
		l.tickerStop = stop
		go l.tickLoop(ticker, stop)
	}
	return l
}

// tickLoop takes its channels as parameters rather than reading l.ticker /
// l.tickerStop on every iteration: Destroy() closes that channel under l.mu
// from another goroutine, and re-reading the struct fields directly here
// (unsynchronized) would race with that write.
func (l *Lobby) tickLoop(ticker *time.Ticker, stop chan struct{}) {
	for {
		select {
		case <-ticker.C:
			l.Tick()
		case <-stop:
			ticker.Stop()
			return
		}
	}
}

// AddConnection registers a freshly upgraded connection, wires its message
// and close handlers, and enforces the connection cap and join timeout.
func (l *Lobby) AddConnection(conn Conn) *Session {
	l.mu.Lock()
	if len(l.sessions) >= MaxConnections {
		l.mu.Unlock()
		sendJSON(conn, "error", map[string]interface{}{
			"type": "error", "code": "server_busy",
			"message": "The server has too many open connections.",
		})
		conn.Close(1013, "Server busy")
		return nil
	}

	session := &Session{
		ID:                     randomID(),
		Connection:             conn,
		MessageWindowStartedAt: l.now(),
	}
	l.sessions[session.ID] = session
	l.mu.Unlock()

	conn.OnMessage(func(raw string) { l.handleMessage(session, raw) })
	conn.OnClose(func() { l.removeSession(session) })

	session.JoinTimer = time.AfterFunc(JoinTimeoutMs*time.Millisecond, func() {
		l.mu.Lock()
		_, stillConnected := l.sessions[session.ID]
		shouldTimeout := stillConnected && !session.Joined
		l.mu.Unlock()
		if !shouldTimeout {
			return
		}
		l.sendError(session, "join_timeout", "A nickname was not provided in time.")
		conn.Close(1008, "Join timeout")
	})

	sendJSON(conn, "connected", map[string]interface{}{"type": "connected"})
	return session
}

type incomingEnvelope struct {
	Type     string `json:"type"`
	Nickname string `json:"nickname"`
	Text     string `json:"text"`
	Seq      *int64 `json:"seq"`
	Keys     *int   `json:"keys"`
}

func (l *Lobby) handleMessage(session *Session, raw string) {
	receivedAt := l.now()

	l.mu.Lock()
	if receivedAt-session.MessageWindowStartedAt >= 1000 {
		session.MessageWindowStartedAt = receivedAt
		session.MessageCount = 0
	}
	session.MessageCount++
	rateExceeded := session.MessageCount > MaxMessagesPerSecond
	l.mu.Unlock()

	if rateExceeded {
		session.Connection.Close(1008, "Message rate exceeded")
		return
	}

	var msg incomingEnvelope
	if err := json.Unmarshal([]byte(raw), &msg); err != nil {
		l.sendError(session, "invalid_message", "The server received invalid JSON.")
		return
	}

	l.mu.Lock()
	activeGame := l.game
	gameStarted := l.phase == "started" && l.game != nil
	l.mu.Unlock()

	switch {
	case msg.Type == "join":
		l.join(session, msg.Nickname)
	case msg.Type == "chat":
		l.chat(session, msg.Text)
	case gameStarted && (msg.Type == "input" || msg.Type == "place_bomb"):
		l.routeGameMessage(session, msg, activeGame)
	default:
		l.sendError(session, "unknown_message", "That message type is not supported.")
	}
}

var suppressedGameErrors = map[string]bool{
	"stale_input":        true,
	"bomb_not_available": true,
	"player_eliminated":  true,
	"game_not_running":   true,
}

func (l *Lobby) routeGameMessage(session *Session, msg incomingEnvelope, activeGame *game.GameRoom) {
	var result game.InputResult

	switch msg.Type {
	case "input":
		if msg.Keys == nil {
			result = game.InputResult{Error: "invalid_input"}
		} else {
			hasSeq := msg.Seq != nil
			var seq int64
			if hasSeq {
				seq = *msg.Seq
			}
			result = activeGame.ApplyInput(session.ID, hasSeq, seq, *msg.Keys)
		}
	case "place_bomb":
		if activeGame.PlaceBomb(session.ID) {
			result = game.InputResult{OK: true}
		} else {
			result = game.InputResult{Error: "bomb_not_available"}
		}
	}

	if !result.OK && !suppressedGameErrors[result.Error] {
		l.sendError(session, result.Error, "That game input was rejected.")
	}
}

func (l *Lobby) join(session *Session, nicknameValue string) {
	l.mu.Lock()
	if session.Joined {
		l.mu.Unlock()
		l.sendError(session, "already_joined", "You have already joined the lobby.")
		return
	}

	nickname := cleanNickname(nicknameValue)
	if len([]rune(nickname)) < 2 {
		l.mu.Unlock()
		l.sendError(session, "invalid_nickname", "Nickname must contain 2 to 16 characters.")
		return
	}

	if l.phase == "started" || len(l.playerOrder) >= MaxPlayers {
		l.mu.Unlock()
		l.sendError(session, "lobby_full", "This lobby is full or its game has started.")
		return
	}

	lowerNickname := strings.ToLower(nickname)
	for _, id := range l.playerOrder {
		if strings.ToLower(l.sessions[id].Nickname) == lowerNickname {
			l.mu.Unlock()
			l.sendError(session, "nickname_taken", "That nickname is already in use.")
			return
		}
	}

	session.Nickname = nickname
	session.Joined = true
	if session.JoinTimer != nil {
		session.JoinTimer.Stop()
		session.JoinTimer = nil
	}
	l.playerOrder = append(l.playerOrder, session.ID)
	historySnapshot := append([]ChatMessage(nil), l.chatLog.history...)
	l.mu.Unlock()

	sendJSON(session.Connection, "joined", map[string]interface{}{
		"type":        "joined",
		"player":      map[string]interface{}{"id": session.ID, "nickname": nickname},
		"chatHistory": historySnapshot,
	})

	l.addSystemMessage(nickname + " joined the lobby.")
	l.updateLobbyTiming()
	l.broadcastState(true)
}

func (l *Lobby) chat(session *Session, textValue string) {
	l.mu.Lock()
	if !session.Joined {
		l.mu.Unlock()
		l.sendError(session, "not_joined", "Join the lobby before chatting.")
		return
	}

	text := cleanChat(textValue)
	if text == "" {
		l.mu.Unlock()
		return
	}

	now := l.now()
	if now-session.LastChatAt < 300 {
		l.mu.Unlock()
		l.sendError(session, "chat_rate_limit", "Please wait before sending another message.")
		return
	}

	session.LastChatAt = now
	message := l.chatLog.createPlayerMessage(session.ID, session.Nickname, text)
	l.chatLog.remember(message)
	recipients := l.connectedPlayersLocked()
	l.mu.Unlock()

	broadcastTo(recipients, "chat", map[string]interface{}{"type": "chat", "message": message})
}

// removeSession is the OnClose handler: it always forgets the connection,
// but only treats it as a lobby departure (game disconnect, system message,
// timing update, broadcast) if the session had actually joined.
func (l *Lobby) removeSession(session *Session) {
	l.mu.Lock()
	if _, existed := l.sessions[session.ID]; !existed {
		l.mu.Unlock()
		return
	}
	delete(l.sessions, session.ID)
	if session.JoinTimer != nil {
		session.JoinTimer.Stop()
	}

	wasPlayer := session.Joined
	if wasPlayer {
		for i, id := range l.playerOrder {
			if id == session.ID {
				l.playerOrder = append(l.playerOrder[:i], l.playerOrder[i+1:]...)
				break
			}
		}
	}
	activeGame := l.game
	nickname := session.Nickname
	l.mu.Unlock()

	if !wasPlayer {
		return
	}
	if activeGame != nil {
		activeGame.DisconnectPlayer(session.ID)
	}
	l.addSystemMessage(nickname + " left the lobby.")
	l.updateLobbyTiming()
	l.broadcastState(true)
}

func (l *Lobby) updateLobbyTiming() {
	l.mu.Lock()
	if l.phase == "started" {
		l.mu.Unlock()
		return
	}

	count := len(l.playerOrder)
	if count < MinPlayers {
		l.phase = "waiting"
		l.deadline = nil
		l.lastBroadcastSecond = nil
		l.mu.Unlock()
		return
	}

	if l.phase == "countdown" {
		l.mu.Unlock()
		return
	}

	if count >= MaxPlayers {
		l.mu.Unlock()
		l.beginCountdown()
		return
	}

	if l.deadline == nil {
		deadline := l.now() + WaitDurationMs
		l.deadline = &deadline
		l.lastBroadcastSecond = nil
	}
	l.mu.Unlock()
}

func (l *Lobby) beginCountdown() {
	l.mu.Lock()
	l.phase = "countdown"
	deadline := l.now() + CountdownDurationMs
	l.deadline = &deadline
	l.lastBroadcastSecond = nil
	l.mu.Unlock()

	l.broadcastState(true)
}

// Tick drives the waiting/countdown timers. Called every 250ms by the
// internal ticker in production, or manually by tests.
func (l *Lobby) Tick() {
	l.mu.Lock()
	if l.deadline == nil || l.phase == "started" {
		l.mu.Unlock()
		return
	}

	if len(l.playerOrder) < MinPlayers {
		l.mu.Unlock()
		l.updateLobbyTiming()
		l.broadcastState(true)
		return
	}

	remainingMs := math.Max(0, *l.deadline-l.now())
	second := int(math.Ceil(remainingMs / 1000))
	shouldBroadcast := l.lastBroadcastSecond == nil || *l.lastBroadcastSecond != second
	phase := l.phase
	l.mu.Unlock()

	if shouldBroadcast {
		l.broadcastState(false)
	}
	if remainingMs > 0 {
		return
	}

	if phase == "waiting" {
		l.beginCountdown()
	} else if phase == "countdown" {
		l.StartGame()
	}
}

func (l *Lobby) publicPlayersLocked() []map[string]interface{} {
	players := make([]map[string]interface{}, 0, len(l.playerOrder))
	for _, id := range l.playerOrder {
		s := l.sessions[id]
		players = append(players, map[string]interface{}{"id": s.ID, "nickname": s.Nickname})
	}
	return players
}

func (l *Lobby) connectedPlayersLocked() []*Session {
	sessions := make([]*Session, 0, len(l.playerOrder))
	for _, id := range l.playerOrder {
		sessions = append(sessions, l.sessions[id])
	}
	return sessions
}

func (l *Lobby) stateMessageLocked() (map[string]interface{}, *int) {
	var remainingSeconds interface{}
	var secondPtr *int
	if l.deadline != nil {
		remainingMs := math.Max(0, *l.deadline-l.now())
		second := int(math.Ceil(remainingMs / 1000))
		remainingSeconds = second
		secondPtr = &second
	}
	message := map[string]interface{}{
		"type":             "lobby_state",
		"phase":            l.phase,
		"players":          l.publicPlayersLocked(),
		"maxPlayers":       MaxPlayers,
		"remainingSeconds": remainingSeconds,
	}
	return message, secondPtr
}

func (l *Lobby) broadcastState(force bool) {
	l.mu.Lock()
	message, second := l.stateMessageLocked()
	if !force && intPtrEqual(second, l.lastBroadcastSecond) {
		l.mu.Unlock()
		return
	}
	l.lastBroadcastSecond = second
	recipients := l.connectedPlayersLocked()
	l.mu.Unlock()

	broadcastTo(recipients, "lobby_state", message)
}

func intPtrEqual(a, b *int) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// StartGame transitions the lobby into "started" and hands the joined
// players off to a fresh game.GameRoom. Safe to call once; a second call
// (e.g. a race between the countdown timer and a 4th-player join) is a
// no-op.
func (l *Lobby) StartGame() bool {
	l.mu.Lock()
	if l.phase == "started" || len(l.playerOrder) < MinPlayers {
		l.mu.Unlock()
		return false
	}
	l.phase = "started"
	l.deadline = nil
	l.lastBroadcastSecond = nil
	players := l.publicPlayersLocked()
	recipients := l.connectedPlayersLocked()
	l.mu.Unlock()

	broadcastTo(recipients, "lobby_state", map[string]interface{}{
		"type": "lobby_state", "phase": "started", "players": players,
		"maxPlayers": MaxPlayers, "remainingSeconds": nil,
	})
	broadcastTo(recipients, "game_start", map[string]interface{}{"type": "game_start", "players": players})

	playerInfos := make([]game.PlayerInfo, len(players))
	for i, p := range players {
		playerInfos[i] = game.PlayerInfo{ID: p["id"].(string), Nickname: p["nickname"].(string)}
	}

	room, err := game.NewGameRoom(game.GameRoomOptions{
		Players: playerInfos,
		Broadcast: func(message map[string]interface{}) {
			l.mu.Lock()
			recipients := l.connectedPlayersLocked()
			l.mu.Unlock()
			messageType, _ := message["type"].(string)
			data, marshalErr := json.Marshal(message)
			if marshalErr != nil {
				return
			}
			for _, s := range recipients {
				s.Connection.Send(messageType, data)
			}
		},
		AutoStart: false,
		AutoTick:  true,
	})
	if err != nil {
		return false
	}

	l.mu.Lock()
	l.game = room
	l.mu.Unlock()

	room.Start()
	return true
}

func (l *Lobby) addSystemMessage(text string) {
	l.mu.Lock()
	message := l.chatLog.createSystemMessage(text)
	l.chatLog.remember(message)
	recipients := l.connectedPlayersLocked()
	l.mu.Unlock()

	broadcastTo(recipients, "chat", map[string]interface{}{"type": "chat", "message": message})
}

func (l *Lobby) sendError(session *Session, code, message string) {
	sendJSON(session.Connection, "error", map[string]interface{}{
		"type": "error", "code": code, "message": message,
	})
}

func sendJSON(conn Conn, messageType string, payload map[string]interface{}) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	conn.Send(messageType, data)
}

func broadcastTo(sessions []*Session, messageType string, payload map[string]interface{}) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	for _, s := range sessions {
		s.Connection.Send(messageType, data)
	}
}

// Destroy stops the ticker, tears down the active game (if any), and closes
// every connection. Safe to call once.
func (l *Lobby) Destroy() {
	l.mu.Lock()
	if l.destroyed {
		l.mu.Unlock()
		return
	}
	l.destroyed = true
	if l.tickerStop != nil {
		close(l.tickerStop)
	}
	activeGame := l.game
	sessions := make([]*Session, 0, len(l.sessions))
	for _, s := range l.sessions {
		sessions = append(sessions, s)
	}
	l.sessions = make(map[string]*Session)
	l.playerOrder = nil
	l.mu.Unlock()

	if activeGame != nil {
		activeGame.Destroy()
	}
	for _, s := range sessions {
		if s.JoinTimer != nil {
			s.JoinTimer.Stop()
		}
		s.Connection.Close(1001, "Server shutting down")
	}
}
