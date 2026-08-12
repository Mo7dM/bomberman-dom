function createGameSocket(handlers) {
  let socket = null
  let generation = 0
  const intentionalClosures = new WeakSet()

  function connect() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const currentSocket = new WebSocket(`${protocol}//${window.location.host}/ws`)
    const currentGeneration = ++generation
    socket = currentSocket
    handlers.onStatus('connecting')

    const isCurrent = () => socket === currentSocket && generation === currentGeneration

    currentSocket.addEventListener('open', () => {
      if (isCurrent()) handlers.onStatus('connected')
    })
    currentSocket.addEventListener('message', event => {
      if (!isCurrent()) return
      try {
        const message = JSON.parse(event.data)
        if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
          throw new TypeError('Invalid message envelope')
        }
        handlers.onMessage(message)
      } catch {
        handlers.onError('The server sent an unreadable message.')
      }
    })
    currentSocket.addEventListener('close', () => {
      if (!isCurrent()) return
      handlers.onStatus(intentionalClosures.has(currentSocket) ? 'disconnected' : 'lost')
    })
    currentSocket.addEventListener('error', () => {
      if (isCurrent()) handlers.onError('Could not connect to the game server.')
    })
  }

  function send(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    return true
  }

  function close() {
    if (socket) {
      intentionalClosures.add(socket)
      socket.close()
    }
  }

  return { connect, send, close }
}

export { createGameSocket }
