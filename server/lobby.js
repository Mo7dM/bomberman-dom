import crypto from 'node:crypto'

const MAX_PLAYERS = 4
const MIN_PLAYERS = 2
const WAIT_DURATION_MS = 20_000
const COUNTDOWN_DURATION_MS = 10_000

function cleanNickname(value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/\s+/g, ' ').slice(0, 16)
}

function cleanChat(value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 240)
}

class Lobby {
  constructor(options = {}) {
    this.players = new Map()
    this.phase = 'waiting'
    this.deadline = null
    this.lastBroadcastSecond = null
    this.now = options.now || Date.now
    this.timer = options.timer !== undefined
      ? options.timer
      : setInterval(() => this.tick(), 250)
    this.chatHistory = []
  }

  addConnection(connection) {
    const session = {
      id: crypto.randomUUID(),
      connection,
      nickname: null,
      lastChatAt: 0
    }

    connection.onMessage(raw => this.handleMessage(session, raw))
    connection.onClose(() => this.removePlayer(session))
    connection.send({ type: 'connected' })
    return session
  }

  handleMessage(session, raw) {
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      this.sendError(session, 'invalid_message', 'The server received invalid JSON.')
      return
    }

    if (message.type === 'join') {
      this.join(session, message.nickname)
    } else if (message.type === 'chat') {
      this.chat(session, message.text)
    } else {
      this.sendError(session, 'unknown_message', 'That message type is not supported.')
    }
  }

  join(session, nicknameValue) {
    if (session.nickname) {
      this.sendError(session, 'already_joined', 'You have already joined the lobby.')
      return
    }

    const nickname = cleanNickname(nicknameValue)
    if (nickname.length < 2) {
      this.sendError(session, 'invalid_nickname', 'Nickname must contain 2 to 16 characters.')
      return
    }

    if (this.phase === 'started' || this.players.size >= MAX_PLAYERS) {
      this.sendError(session, 'lobby_full', 'This lobby is full or its game has started.')
      return
    }

    const duplicate = [...this.players.values()].some(
      player => player.nickname.toLowerCase() === nickname.toLowerCase()
    )
    if (duplicate) {
      this.sendError(session, 'nickname_taken', 'That nickname is already in use.')
      return
    }

    session.nickname = nickname
    this.players.set(session.id, session)
    session.connection.send({
      type: 'joined',
      player: { id: session.id, nickname },
      chatHistory: this.chatHistory
    })
    this.addSystemMessage(`${nickname} joined the lobby.`)
    this.updateLobbyTiming()
    this.broadcastState(true)
  }

  chat(session, textValue) {
    if (!session.nickname) {
      this.sendError(session, 'not_joined', 'Join the lobby before chatting.')
      return
    }

    const text = cleanChat(textValue)
    if (!text) return

    const now = this.now()
    if (now - session.lastChatAt < 300) {
      this.sendError(session, 'chat_rate_limit', 'Please wait before sending another message.')
      return
    }

    session.lastChatAt = now
    const chatMessage = {
      id: crypto.randomUUID(),
      kind: 'player',
      playerId: session.id,
      nickname: session.nickname,
      text,
      timestamp: now
    }
    this.rememberChat(chatMessage)
    this.broadcast({ type: 'chat', message: chatMessage })
  }

  removePlayer(session) {
    if (!this.players.delete(session.id)) return
    this.addSystemMessage(`${session.nickname} left the lobby.`)
    this.updateLobbyTiming()
    this.broadcastState(true)
  }

  updateLobbyTiming() {
    if (this.phase === 'started') return

    if (this.players.size < MIN_PLAYERS) {
      this.phase = 'waiting'
      this.deadline = null
      this.lastBroadcastSecond = null
      return
    }

    if (this.phase === 'countdown') return

    if (this.players.size >= MAX_PLAYERS) {
      this.beginCountdown()
      return
    }

    if (this.deadline === null) {
      this.phase = 'waiting'
      this.deadline = this.now() + WAIT_DURATION_MS
      this.lastBroadcastSecond = null
    }
  }

  beginCountdown() {
    this.phase = 'countdown'
    this.deadline = this.now() + COUNTDOWN_DURATION_MS
    this.lastBroadcastSecond = null
    this.broadcastState(true)
  }

  tick() {
    if (this.deadline === null || this.phase === 'started') return

    if (this.players.size < MIN_PLAYERS) {
      this.updateLobbyTiming()
      this.broadcastState(true)
      return
    }

    const remainingMs = Math.max(0, this.deadline - this.now())
    const second = Math.ceil(remainingMs / 1000)
    if (second !== this.lastBroadcastSecond) this.broadcastState()

    if (remainingMs > 0) return

    if (this.phase === 'waiting') {
      this.beginCountdown()
    } else if (this.phase === 'countdown') {
      this.phase = 'started'
      this.deadline = null
      this.lastBroadcastSecond = null
      this.broadcastState(true)
      this.broadcast({
        type: 'game_start',
        players: this.publicPlayers()
      })
    }
  }

  publicPlayers() {
    return [...this.players.values()].map(player => ({
      id: player.id,
      nickname: player.nickname
    }))
  }

  stateMessage() {
    const remainingMs = this.deadline === null
      ? null
      : Math.max(0, this.deadline - this.now())

    return {
      type: 'lobby_state',
      phase: this.phase,
      players: this.publicPlayers(),
      maxPlayers: MAX_PLAYERS,
      remainingSeconds: remainingMs === null ? null : Math.ceil(remainingMs / 1000)
    }
  }

  broadcastState(force = false) {
    const message = this.stateMessage()
    if (!force && message.remainingSeconds === this.lastBroadcastSecond) return
    this.lastBroadcastSecond = message.remainingSeconds
    this.broadcast(message)
  }

  addSystemMessage(text) {
    const message = {
      id: crypto.randomUUID(),
      kind: 'system',
      text,
      timestamp: this.now()
    }
    this.rememberChat(message)
    this.broadcast({ type: 'chat', message })
  }

  rememberChat(message) {
    this.chatHistory = [...this.chatHistory.slice(-49), message]
  }

  broadcast(message) {
    this.players.forEach(player => player.connection.send(message))
  }

  sendError(session, code, message) {
    session.connection.send({ type: 'error', code, message })
  }

  destroy() {
    if (this.timer !== null) clearInterval(this.timer)
  }
}

export {
  Lobby,
  MAX_PLAYERS,
  MIN_PLAYERS,
  WAIT_DURATION_MS,
  COUNTDOWN_DURATION_MS,
  cleanNickname,
  cleanChat
}
