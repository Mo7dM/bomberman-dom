import { h } from '../mini-framework/framework/index.js'

function ConnectionBadge(status) {
  const labels = {
    connecting: 'Connecting',
    connected: 'Online',
    lost: 'Connection lost',
    disconnected: 'Offline'
  }
  return h('span', { class: `connection connection--${status}` }, [labels[status] || status])
}

function NicknamePage(state, actions) {
  return h('main', { class: 'page nickname-page' }, [
    h('section', { class: 'hero panel' }, [
      h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, ['💣']),
      h('p', { class: 'eyebrow' }, ['MULTIPLAYER ARENA']),
      h('h1', {}, ['Bomberman DOM']),
      h('p', { class: 'intro' }, [
        'Choose a nickname, meet your rivals, and be the last bomber standing.'
      ]),
      h('form', {
        class: 'nickname-form',
        onSubmit: event => {
          event.preventDefault()
          actions.join()
        }
      }, [
        h('label', { for: 'nickname' }, ['Nickname']),
        h('div', { class: 'input-row' }, [
          h('input', {
            id: 'nickname',
            name: 'nickname',
            type: 'text',
            value: state.nicknameDraft,
            minlength: '2',
            maxlength: '16',
            autocomplete: 'nickname',
            placeholder: '2–16 characters',
            autofocus: true,
            disabled: state.joining,
            onInput: event => actions.setNickname(event.target.value)
          }, []),
          h('button', { type: 'submit', disabled: state.joining }, [
            state.joining ? 'Joining…' : 'Enter lobby'
          ])
        ]),
        state.error ? h('p', { class: 'form-error', role: 'alert' }, [state.error]) : null
      ]),
      h('div', { class: 'feature-strip' }, [
        h('span', {}, ['2–4 players']),
        h('span', {}, ['3 lives']),
        h('span', {}, ['Real-time chat'])
      ])
    ])
  ])
}

function LobbyStatus(state) {
  let title = 'Waiting for another player'
  let detail = 'The preparation timer starts when at least two players are here.'

  if (state.lobby.phase === 'waiting' && state.lobby.remainingSeconds !== null) {
    title = `Match found — ${state.lobby.remainingSeconds}s`
    detail = 'Waiting briefly for more players. Four players starts the final countdown immediately.'
  } else if (state.lobby.phase === 'countdown') {
    title = `Get ready — ${state.lobby.remainingSeconds}s`
    detail = 'The arena is about to open.'
  } else if (state.lobby.phase === 'started') {
    title = 'Game starting'
    detail = 'Preparing the arena…'
  }

  return h('section', { class: 'status-card panel' }, [
    h('p', { class: 'eyebrow' }, ['MATCH STATUS']),
    h('h2', {}, [title]),
    h('p', { class: 'muted' }, [detail]),
    h('div', { class: 'player-count', 'aria-label': `${state.lobby.players.length} of ${state.lobby.maxPlayers} players` }, [
      h('strong', {}, [String(state.lobby.players.length)]),
      h('span', {}, [` / ${state.lobby.maxPlayers} players`])
    ]),
    h('div', { class: 'player-slots' }, Array.from({ length: state.lobby.maxPlayers }, (_, index) => {
      const player = state.lobby.players[index]
      return h('div', { class: `player-slot${player ? ' player-slot--filled' : ''}`, key: player?.id || `empty-${index}` }, [
        h('span', { class: 'player-avatar' }, [player ? player.nickname[0].toUpperCase() : '?']),
        h('span', {}, [player ? player.nickname : 'Waiting…']),
        player?.id === state.player.id ? h('small', {}, ['You']) : null
      ])
    }))
  ])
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

function LobbyPage(state, actions) {
  return h('main', { class: 'page lobby-page' }, [
    h('header', { class: 'topbar' }, [
      h('a', { class: 'wordmark', href: '#/', onClick: event => event.preventDefault() }, ['💣 Bomberman DOM']),
      h('span', { class: 'signed-in' }, [`Playing as ${state.player.nickname}`])
    ]),
    state.error ? h('p', { class: 'banner-error', role: 'alert' }, [state.error]) : null,
    h('div', { class: 'lobby-grid' }, [
      LobbyStatus(state),
      ChatPanel(state, actions)
    ])
  ])
}

function GamePage(state) {
  return h('main', { class: 'page game-placeholder' }, [
    h('section', { class: 'panel' }, [
      h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, ['💥']),
      h('p', { class: 'eyebrow' }, ['LOBBY MILESTONE COMPLETE']),
      h('h1', {}, ['The match is ready']),
      h('p', { class: 'intro' }, [
        `${state.lobby.players.length} players synchronized successfully. The DOM arena is the next milestone.`
      ]),
      h('ul', { class: 'ready-list' }, state.lobby.players.map(player =>
        h('li', { key: player.id }, [player.nickname])
      ))
    ])
  ])
}

function App(state, actions) {
  if (state.screen === 'lobby' && state.player) return LobbyPage(state, actions)
  if (state.screen === 'game' && state.player) return GamePage(state)
  return NicknamePage(state, actions)
}

export { App }
