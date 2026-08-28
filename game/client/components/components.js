import { h } from '../../../framework/index.js'
import { GamePage } from './game-components.js'
import { ChatPanel } from '../chat.js'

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

function App(state, actions) {
  if (state.screen === 'lobby' && state.player) return LobbyPage(state, actions)
  if (state.screen === 'game' && state.player) return GamePage(state, actions)
  return NicknamePage(state, actions)
}

export { App }
