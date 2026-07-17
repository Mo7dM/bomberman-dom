import { mount, updateDOM, createStore, createRouter } from '../mini-framework/framework/index.js'
import { App } from './components.js'
import { createGameSocket } from './network.js'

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
  error: ''
})

let currentVNode = null
let rootElement = null
let pendingNickname = ''

const router = createRouter({
  '/': () => store.setState({ screen: 'nickname' }),
  '/lobby': () => {
    if (!store.getState().player) {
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
      router.navigate('/lobby')
    } else if (message.type === 'lobby_state') {
      store.setState({
        lobby: {
          phase: message.phase,
          players: message.players,
          maxPlayers: message.maxPlayers,
          remainingSeconds: message.remainingSeconds
        }
      })
    } else if (message.type === 'chat') {
      const messages = store.getState().messages
      store.setState({ messages: [...messages.slice(-99), message.message] })
      requestAnimationFrame(() => {
        const list = document.querySelector('.chat-messages')
        if (list) list.scrollTop = list.scrollHeight
      })
    } else if (message.type === 'game_start') {
      router.navigate('/game')
    } else if (message.type === 'error') {
      pendingNickname = ''
      store.setState({ error: message.message, joining: false })
    }
  }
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
  }
}

function render() {
  const newVNode = App(store.getState(), actions)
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
window.addEventListener('beforeunload', () => gameSocket.close())
