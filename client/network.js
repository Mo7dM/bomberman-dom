function createGameSocket(handlers) {
  let socket = null
  let intentionallyClosed = false

  function connect() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return
    }

    intentionallyClosed = false
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    socket = new WebSocket(`${protocol}//${window.location.host}/ws`)
    handlers.onStatus('connecting')

    socket.addEventListener('open', () => handlers.onStatus('connected'))
    socket.addEventListener('message', event => {
      try {
        handlers.onMessage(JSON.parse(event.data))
      } catch {
        handlers.onError('The server sent an unreadable message.')
      }
    })
    socket.addEventListener('close', () => {
      handlers.onStatus(intentionallyClosed ? 'disconnected' : 'lost')
    })
    socket.addEventListener('error', () => {
      handlers.onError('Could not connect to the game server.')
    })
  }

  function send(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    return true
  }

  function close() {
    intentionallyClosed = true
    if (socket) socket.close()
  }

  return { connect, send, close }
}

export { createGameSocket }
