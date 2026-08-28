import crypto from 'node:crypto'
import { GameRoom } from './game.js'

const MAX_PLAYERS = 4
const MIN_PLAYERS = 2
const WAIT_DURATION_MS = 20_000
const COUNTDOWN_DURATION_MS = 10_000
const MAX_CONNECTIONS = 32
const JOIN_TIMEOUT_MS = 15_000
const MAX_MESSAGES_PER_SECOND = 120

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
    this.sessions = new Map()
    this.phase = 'waiting'
    this.deadline = null
    this.lastBroadcastSecond = null
    this.now = options.now || Date.now
    this.timer = options.timer !== undefined
      ? options.timer
      : setInterval(() => this.tick(), 250)
    this.chatHistory = []
    this.game = null
  }

  addConnection(connection) {
    if (this.sessions.size >= MAX_CONNECTIONS) {
      connection.send({ type: 'error', code: 'server_busy', message: 'The server has too many open connections.' })
      connection.close(1013, 'Server busy')
      return null
    }

    const session = {
      id: crypto.randomUUID(),
      connection,
      nickname: null,
      lastChatAt: 0,
      messageWindowStartedAt: this.now(),
      messageCount: 0,
      joinTimer: null
    }

    connection.onMessage(raw => this.handleMessage(session, raw))
    connection.onClose(() => this.removeSession(session))
    this.sessions.set(session.id, session)
    session.joinTimer = setTimeout(() => {
      if (session.nickname || !this.sessions.has(session.id)) return
      this.sendError(session, 'join_timeout', 'A nickname was not provided in time.')
      connection.close(1008, 'Join timeout')
    }, JOIN_TIMEOUT_MS)
    session.joinTimer.unref?.()
    connection.send({ type: 'connected' })
    return session
  }

  handleMessage(session, raw) {
    const receivedAt = this.now()
    if (receivedAt - session.messageWindowStartedAt >= 1000) {
      session.messageWindowStartedAt = receivedAt
      session.messageCount = 0
    }
    session.messageCount += 1
    if (session.messageCount > MAX_MESSAGES_PER_SECOND) {
      session.connection.close(1008, 'Message rate exceeded')
      return
    }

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
    } else if (this.phase === 'started' && this.game &&
      ['input', 'player_input', 'place_bomb'].includes(message.type)) {
      const result = this.game.handleMessage(session.id, message)
      if (!result.ok && ![
        'stale_input',
        'bomb_not_available',
        'player_eliminated',
        'game_not_running'
      ].includes(result.error)) {
        this.sendError(session, result.error, 'That game input was rejected.')
      }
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
    clearTimeout(session.joinTimer)
    session.joinTimer = null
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

  removeSession(session) {
    if (!this.sessions.delete(session.id)) return
    if (session.joinTimer !== null) clearTimeout(session.joinTimer)
    if (!this.players.delete(session.id)) return
    if (this.game) this.game.disconnectPlayer(session.id)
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
      this.startGame()
    }
  }

  startGame() {
    if (this.phase === 'started' || this.players.size < MIN_PLAYERS) return false
    this.phase = 'started'
    this.deadline = null
    this.lastBroadcastSecond = null
    this.broadcastState(true)
    this.broadcast({ type: 'game_start', players: this.publicPlayers() })
    this.game = new GameRoom({
      players: this.publicPlayers(),
      broadcast: message => this.broadcast(message)
    })
    this.game.start()
    return true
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
    if (this.game) this.game.destroy()
    this.sessions.forEach(session => {
      if (session.joinTimer !== null) clearTimeout(session.joinTimer)
      session.connection.close(1001, 'Server shutting down')
    })
    this.sessions.clear()
    this.players.clear()
  }
}

export {
  Lobby,
  MAX_PLAYERS,
  MIN_PLAYERS,
  WAIT_DURATION_MS,
  COUNTDOWN_DURATION_MS,
  MAX_CONNECTIONS,
  JOIN_TIMEOUT_MS,
  cleanNickname,
  cleanChat
}
