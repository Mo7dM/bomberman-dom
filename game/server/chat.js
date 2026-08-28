import crypto from 'node:crypto'

function cleanChat(value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 240)
}

class ChatLog {
  constructor(options = {}) {
    this.now = options.now || Date.now
    this.history = []
  }

  createPlayerMessage(session, text) {
    return {
      id: crypto.randomUUID(),
      kind: 'player',
      playerId: session.id,
      nickname: session.nickname,
      text,
      timestamp: this.now()
    }
  }

  createSystemMessage(text) {
    return {
      id: crypto.randomUUID(),
      kind: 'system',
      text,
      timestamp: this.now()
    }
  }

  remember(message) {
    this.history = [...this.history.slice(-49), message]
  }
}

export { cleanChat, ChatLog }
