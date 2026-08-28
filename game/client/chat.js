import { h } from '../../framework/index.js'

function ConnectionBadge(status) {
  const labels = {
    connecting: 'Connecting',
    connected: 'Online',
    lost: 'Connection lost',
    disconnected: 'Offline'
  }
  return h('span', { class: `connection connection--${status}` }, [labels[status] || status])
}

function ChatPanel(state, actions) {
  const messages = state.messages.map(message => {
    const mine = message.playerId === state.player.id
    const className = message.kind === 'system'
      ? 'chat-message chat-message--system'
      : `chat-message${mine ? ' chat-message--mine' : ''}`

    if (message.kind === 'system') {
      return h('li', { class: className, key: message.id }, [message.text])
    }

    return h('li', { class: className, key: message.id }, [
      h('div', { class: 'chat-meta' }, [mine ? 'You' : message.nickname]),
      h('p', {}, [message.text])
    ])
  })

  return h('section', { class: 'chat panel' }, [
    h('div', { class: 'panel-heading' }, [
      h('div', {}, [
        h('p', { class: 'eyebrow' }, ['LIVE']),
        h('h2', {}, ['Lobby chat'])
      ]),
      ConnectionBadge(state.connectionStatus)
    ]),
    h('ul', { class: 'chat-messages', 'aria-live': 'polite' }, messages.length
      ? messages
      : [h('li', { class: 'chat-empty' }, ['Messages from the lobby will appear here.'])]),
    h('form', {
      class: 'chat-form',
      onSubmit: event => {
        event.preventDefault()
        actions.sendChat()
      }
    }, [
      h('label', { class: 'sr-only', for: 'chat-message' }, ['Chat message']),
      h('input', {
        id: 'chat-message',
        type: 'text',
        value: state.chatDraft,
        maxlength: '240',
        autocomplete: 'off',
        placeholder: 'Say something…',
        onInput: event => actions.setChatDraft(event.target.value)
      }, []),
      h('button', { type: 'submit' }, ['Send'])
    ])
  ])
}

function GameChat(state, actions) {
  const recentMessages = state.messages.slice(-20)
  return h('section', { class: 'game-card game-chat' }, [
    h('div', { class: 'game-card__heading' }, [
      h('p', { class: 'eyebrow' }, ['MATCH CHAT']),
      h('span', { class: `connection connection--${state.connectionStatus}` }, [
        state.connectionStatus === 'connected' ? 'Online' : state.connectionStatus
      ])
    ]),
    h('ul', { class: 'game-chat__messages', 'aria-live': 'polite' }, recentMessages.map(message =>
      h('li', {
        class: message.kind === 'system' ? 'game-chat__system' : '',
        key: message.id
      }, message.kind === 'system'
        ? [message.text]
        : [h('strong', {}, [message.playerId === state.player.id ? 'You' : message.nickname]), `: ${message.text}`])
    )),
    h('form', {
      class: 'game-chat__form',
      onSubmit: event => {
        event.preventDefault()
        actions.sendChat()
      }
    }, [
      h('label', { class: 'sr-only', for: 'game-chat-message' }, ['Match chat message']),
      h('input', {
        id: 'game-chat-message',
        type: 'text',
        value: state.chatDraft,
        maxlength: '240',
        autocomplete: 'off',
        placeholder: 'Message…',
        onInput: event => actions.setChatDraft(event.target.value)
      }, []),
      h('button', { type: 'submit', 'aria-label': 'Send chat message' }, ['↑'])
    ])
  ])
}

export { ChatPanel, GameChat }
