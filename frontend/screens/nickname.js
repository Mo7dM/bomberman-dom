import { h } from '../framework/index.js'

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

export { NicknamePage }
