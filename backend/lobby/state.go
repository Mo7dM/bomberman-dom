package lobby

import (
	"encoding/json"
	"math"

	"bomberman-dom/backend/game"
)

// publicPlayersLocked returns a list of public player info maps.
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

// Restart ends a finished match and sends every still-connected player back
// to the waiting room — it does not start a new match itself. From there the
// normal lobby timing (updateLobbyTiming) takes over, just as it would for
// any other group of joined players: an immediate countdown if the room is
// full, a short wait otherwise. Any joined player may trigger it once the
// current match has ended; requesting it early is rejected.
func (l *Lobby) Restart(session *Session) {
	l.mu.Lock()
	if !session.Joined {
		l.mu.Unlock()
		l.sendError(session, "not_joined", "Join the lobby before restarting.")
		return
	}
	activeGame := l.game
	l.mu.Unlock()

	if activeGame == nil || activeGame.Phase() != "ended" {
		l.sendError(session, "restart_not_allowed", "The match must finish before restarting.")
		return
	}

	l.mu.Lock()
	l.game = nil
	l.phase = "waiting"
	l.deadline = nil
	l.lastBroadcastSecond = nil
	l.mu.Unlock()

	activeGame.Destroy()
	l.clearChat()
	l.addSystemMessage("Back to the lobby — waiting for players…")
	l.updateLobbyTiming()
	l.broadcastState(true)
}

// clearChat wipes the chat history and tells every connected client to clear
// its own local chat log, so a rematch starts with an empty chat instead of
// carrying over the previous match's messages.
func (l *Lobby) clearChat() {
	l.mu.Lock()
	l.chatLog.clear()
	recipients := l.connectedPlayersLocked()
	l.mu.Unlock()

	broadcastTo(recipients, "chat_cleared", map[string]interface{}{"type": "chat_cleared"})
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
	if l.ticker != nil {
		l.ticker.Stop()
		close(l.tickerStop)
	}
	gameRoom := l.game
	l.game = nil
	sessions := make([]*Session, 0, len(l.sessions))
	for _, s := range l.sessions {
		sessions = append(sessions, s)
	}
	l.sessions = make(map[string]*Session)
	l.playerOrder = nil
	l.mu.Unlock()

	if gameRoom != nil {
		gameRoom.Destroy()
	}
	for _, s := range sessions {
		if s.JoinTimer != nil {
			s.JoinTimer.Stop()
		}
		s.Connection.Close(1001, "Server shutting down")
	}
}
