import { mount, updateDOM, createStore, createRouter } from './framework/index.js'
import { NicknamePage } from './screens/nickname.js'
import { LobbyPage } from './screens/waiting.js'
import { GamePage } from './screens/game.js'
import { createGameSocket } from './screens/websocket.js'
import { createGameRuntime } from './game/index.js'

const initialLobby = {
  phase: 'waiting',
  players: [],
  maxPlayers: 4,
  remainingSeconds: null
}

const store = createStore({
  screen: 'nickname',
  nicknameDraft: '',
  chatDraft: '',
  joining: false,
  connectionStatus: 'disconnected',
  player: null,
  lobby: initialLobby,
  messages: [],
  game: null,
  gameResult: null,
  error: ''
})

let currentVNode = null
let rootElement = null
let pendingNickname = ''
let gameRuntime = null

const router = createRouter({
  '/': () => {
    const state = store.getState()
    if (state.game && !state.gameResult) {
      router.navigate('/game')
      return
    }
    store.setState({ screen: 'nickname' })
  },
  '/lobby': () => {
    const state = store.getState()
    if (state.game && !state.gameResult) {
      router.navigate('/game')
      return
    }
    if (!state.player) {
      router.navigate('/')
      return
    }
    store.setState({ screen: 'lobby' })
  },
  '/game': () => {
    if (!store.getState().player) {
      router.navigate('/')
      return
    }
    store.setState({ screen: 'game' })
  }
}, {
  notFound: () => router.navigate('/')
})

const gameSocket = createGameSocket({
  onStatus(status) {
    store.setState({ connectionStatus: status })
    if (status === 'connected' && pendingNickname) {
      gameSocket.send({ type: 'join', nickname: pendingNickname })
    }
    if (status === 'lost' && store.getState().screen === 'game') gameRuntime?.stop()
  },
  onError(error) {
    store.setState({ error, joining: false })
  },
  onMessage(message) {
    if (message.type === 'joined') {
      pendingNickname = ''
      store.setState({
        player: message.player,
        messages: message.chatHistory || [],
        joining: false,
        error: ''
      })
      gameRuntime?.setLocalPlayerId(message.player.id)
      router.navigate('/lobby')
    } else if (message.type === 'lobby_state') {
      const state = store.getState()
      const returningToLobby = state.screen === 'game' && state.gameResult && message.phase !== 'started'
      store.setState({
        lobby: {
          phase: message.phase,
          players: message.players,
          maxPlayers: message.maxPlayers,
          remainingSeconds: message.remainingSeconds
        },
        ...(returningToLobby ? { game: null, gameResult: null } : {})
      })
      if (returningToLobby) router.navigate('/lobby')
    } else if (message.type === 'chat_cleared') {
      store.setState({ messages: [] })
    } else if (message.type === 'chat') {
      const messages = store.getState().messages
      store.setState({ messages: [...messages.slice(-99), message.message] })
      requestAnimationFrame(() => {
        const list = document.querySelector('.chat-messages, .game-chat__messages')
        if (list) list.scrollTop = list.scrollHeight
      })
    } else if (message.type === 'game_start') {
      store.setState({ gameResult: null, error: '' })
      router.navigate('/game')
    } else if (message.type === 'game_init') {
      store.setState({ game: message, gameResult: null, error: '' })
      router.navigate('/game')
      gameRuntime?.handleMessage(message)
    } else if (message.type === 'game_state' || message.type === 'game_event' ||
      message.type === 'map_update' || message.type === 'block_destroyed') {
      gameRuntime?.handleMessage(message)
    } else if (message.type === 'game_over') {
      gameRuntime?.handleMessage(message)
      store.setState({
        gameResult: {
          winnerId: message.winnerId || null,
          winnerNickname: message.winner?.nickname || null,
          draw: !message.winnerId || message.reason === 'draw',
          reason: message.reason
        }
      })
    } else if (message.type === 'error') {
      if (message.code === 'restart_not_allowed') return
      pendingNickname = ''
      store.setState({ error: message.message, joining: false })
    }
  }
})

gameRuntime = createGameRuntime({
  send: message => gameSocket.send(message),
  localPlayerId: null,
  autoStart: false
})

const actions = {
  setNickname(value) {
    store.setState({ nicknameDraft: value.slice(0, 16), error: '' })
  },

  join() {
    const nickname = store.getState().nicknameDraft.trim()
    if (nickname.length < 2) {
      store.setState({ error: 'Nickname must contain at least 2 characters.' })
      return
    }

    pendingNickname = nickname
    store.setState({ joining: true, error: '' })
    gameSocket.connect()

    if (store.getState().connectionStatus === 'connected') {
      gameSocket.send({ type: 'join', nickname })
    }
  },

  setChatDraft(value) {
    store.setState({ chatDraft: value.slice(0, 240), error: '' })
  },

  sendChat() {
    const text = store.getState().chatDraft.trim()
    if (!text) return
    if (gameSocket.send({ type: 'chat', text })) {
      store.setState({ chatDraft: '' })
    }
  },

  restartGame() {
    gameSocket.send({ type: 'restart' })
  }
}

function currentScreen(state) {
  if (state.screen === 'lobby' && state.player) return LobbyPage(state, actions)
  if (state.screen === 'game' && state.player) return GamePage(state, actions)
  return NicknamePage(state, actions)
}

function render() {
  const newVNode = currentScreen(store.getState())
  const container = document.getElementById('app')

  if (currentVNode === null) {
    rootElement = mount(container, newVNode)
  } else {
    rootElement = updateDOM(rootElement, currentVNode, newVNode)
  }
  currentVNode = newVNode
}

store.subscribe(render)
router.init()
window.addEventListener('beforeunload', () => {
  gameRuntime.destroy()
  gameSocket.close()
})
