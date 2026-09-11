import { h } from '../framework/index.js'

const PLAYER_COLORS = ['#38bdf8', '#fb7185', '#4ade80', '#c084fc']

function GameMap(game) {
  const map = game.map

  return h('section', {
    id: 'game-arena',
    class: 'game-arena',
    'data-game-arena': '',
    tabindex: '0',
    style: `--map-width:${map.width};--map-height:${map.height}`,
    'aria-label': 'Bomberman arena'
  }, [
    h('div', { id: 'game-map', class: 'game-map', 'data-game-map': '' }, []),
    h('div', { id: 'game-powerups-layer', class: 'game-layer game-powerups-layer', 'data-game-layer': 'powerups', 'aria-hidden': 'true' }, []),
    h('div', { id: 'game-bombs-layer', class: 'game-layer game-bombs-layer', 'data-game-layer': 'bombs', 'aria-hidden': 'true' }, []),
    h('div', { id: 'game-explosions-layer', class: 'game-layer game-explosions-layer', 'data-game-layer': 'explosions', 'aria-hidden': 'true' }, []),
    h('div', { id: 'game-players-layer', class: 'game-layer game-players-layer', 'data-game-layer': 'players' }, [])
  ])
}

function PlayerHud(game, localPlayerId) {
  return h('section', { class: 'game-card game-roster' }, [
    h('div', { class: 'game-card__heading' }, [
      h('p', { class: 'eyebrow' }, ['PLAYERS']),
      h('span', { id: 'game-fps', class: 'fps-counter', 'data-game-fps': '', title: 'requestAnimationFrame rate' }, ['-- FPS'])
    ]),
    h('div', { id: 'game-hud-list', class: 'game-roster__list', 'data-game-hud-list': '' }, (game.players || []).map((player, index) =>
      h('article', {
        class: `game-hud-player${player.id === localPlayerId ? ' game-hud-player--you' : ''}`,
        'data-player-hud': '',
        'data-player-id': player.id,
        key: `hud-${player.id}`
      }, [
        h('span', {
          class: 'game-hud-player__color',
          style: `--player-color:${PLAYER_COLORS[index % PLAYER_COLORS.length]}`
        }, [player.nickname.slice(0, 1).toUpperCase()]),
        h('span', { class: 'game-hud-player__identity' }, [
          h('strong', {}, [player.nickname]),
          h('small', { 'data-hud-status': '' }, [player.id === localPlayerId ? 'You' : 'Alive'])
        ]),
        h('span', { class: 'game-hud-player__lives', 'data-hud-lives': '', title: 'Lives' }, ['♥♥♥']),
        h('span', { class: 'sr-only', 'data-hud-bombs': '' }, ['1']),
        h('span', { class: 'sr-only', 'data-hud-range': '' }, ['2']),
        h('span', { class: 'sr-only', 'data-hud-speed': '' }, ['1'])
      ])
    ))
  ])
}

function LocalStats() {
  return h('section', { class: 'game-card game-stats' }, [
    h('p', { class: 'eyebrow' }, ['YOUR POWER-UPS']),
    h('div', { class: 'game-stat-grid' }, [
      h('div', {}, [h('span', { 'aria-hidden': 'true' }, ['💣']), h('small', {}, ['Bombs']), h('strong', { id: 'hud-bombs', 'data-local-bombs': '' }, ['1'])]),
      h('div', {}, [h('span', { 'aria-hidden': 'true' }, ['🔥']), h('small', {}, ['Flame']), h('strong', { id: 'hud-range', 'data-local-range': '' }, ['2'])]),
      h('div', {}, [h('span', { 'aria-hidden': 'true' }, ['⚡']), h('small', {}, ['Speed']), h('strong', { id: 'hud-speed', 'data-local-speed': '' }, ['1.0×'])])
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

function ResultOverlay(result, localPlayerId, actions) {
  if (!result) return null
  const won = result.winnerId && result.winnerId === localPlayerId
  const title = result.draw ? 'Draw!' : won ? 'You won!' : `${result.winnerNickname || 'A rival'} wins`
  const detail = result.draw
    ? 'No bombers survived the final blast.'
    : won
      ? 'You are the last bomber standing.'
      : 'You fought well. Ready for a rematch?'

  return h('div', { class: 'game-result', role: 'dialog', 'aria-modal': 'true' }, [
    h('div', { class: 'game-result__card panel' }, [
      h('span', { class: 'game-result__icon', 'aria-hidden': 'true' }, [won ? '🏆' : result.draw ? '💥' : '☠️']),
      h('p', { class: 'eyebrow' }, ['MATCH OVER']),
      h('h1', {}, [title]),
      h('p', { class: 'muted' }, [detail]),
      h('button', {
        type: 'button',
        class: 'game-result__restart',
        onClick: () => actions.restartGame()
      }, ['Back to Lobby'])
    ])
  ])
}

function LoadingGame() {
  return h('main', { class: 'page game-loading' }, [
    h('section', { class: 'panel' }, [
      h('span', { class: 'game-loading__bomb', 'aria-hidden': 'true' }, ['💣']),
      h('p', { class: 'eyebrow' }, ['BUILDING ARENA']),
      h('h1', {}, ['Loading match…']),
      h('p', { class: 'muted' }, ['Synchronizing the map and players with the server.'])
    ])
  ])
}

function GamePage(state, actions) {
  if (!state.game || !state.game.map) return LoadingGame()

  return h('main', { class: 'game-page' }, [
    h('header', { class: 'game-topbar' }, [
      h('div', {}, [
        h('span', { class: 'wordmark' }, ['💣 Bomberman DOM']),
        h('span', { id: 'game-status', class: 'game-status', 'data-game-status': '', role: 'status' }, ['Fight!'])
      ]),
      h('div', { class: 'game-controls-inline', 'aria-label': 'Controls' }, [
        h('span', {}, ['Move']), h('kbd', {}, ['WASD']), h('span', {}, ['or']), h('kbd', {}, ['Arrows']),
        h('span', {}, ['Bomb']), h('kbd', {}, ['Space'])
      ])
    ]),
    h('div', { class: `game-error-slot${state.error ? ' game-error-slot--visible' : ''}` }, [
      state.error ? h('p', { class: 'banner-error', role: 'alert' }, [state.error]) : null
    ]),
    h('div', { class: 'game-layout' }, [
      h('div', { class: 'game-board-wrap' }, [GameMap(state.game)]),
      h('aside', { class: 'game-sidebar' }, [
        PlayerHud(state.game, state.player.id),
        LocalStats(),
        GameChat(state, actions)
      ])
    ]),
    ResultOverlay(state.gameResult, state.player.id, actions)
  ])
}

export { GamePage }
