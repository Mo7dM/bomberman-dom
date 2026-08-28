import test from 'node:test'
import assert from 'node:assert/strict'
import { Lobby, cleanNickname, cleanChat } from '../game/server/lobby.js'

class FakeConnection {
  constructor() {
    this.messages = []
    this.messageHandler = null
    this.closeHandler = null
  }

  onMessage(handler) { this.messageHandler = handler }
  onClose(handler) { this.closeHandler = handler }
  send(message) { this.messages.push(message) }
  receive(message) { this.messageHandler(JSON.stringify(message)) }
  close() { this.closeHandler() }
}

function setupLobby() {
  let now = 1_000
  const lobby = new Lobby({ now: () => now, timer: null })
  return {
    lobby,
    advance(milliseconds) {
      now += milliseconds
      lobby.tick()
    },
    join(nickname) {
      const connection = new FakeConnection()
      lobby.addConnection(connection)
      connection.receive({ type: 'join', nickname })
      return connection
    }
  }
}

test('nickname and chat input are normalized and limited', () => {
  assert.equal(cleanNickname('  Bomber   One  '), 'Bomber One')
  assert.equal(cleanNickname('x'.repeat(20)).length, 16)
  assert.equal(cleanChat('  hello\nworld  '), 'helloworld')
  assert.equal(cleanChat('x'.repeat(300)).length, 240)
})

test('two players trigger 20 second wait then 10 second countdown', () => {
  const context = setupLobby()
  context.join('Alpha')
  context.join('Bravo')

  assert.equal(context.lobby.phase, 'waiting')
  assert.equal(context.lobby.stateMessage().remainingSeconds, 20)

  context.advance(20_000)
  assert.equal(context.lobby.phase, 'countdown')
  assert.equal(context.lobby.stateMessage().remainingSeconds, 10)

  context.advance(10_000)
  assert.equal(context.lobby.phase, 'started')
})

test('fourth player starts countdown immediately', () => {
  const context = setupLobby()
  context.join('Alpha')
  context.join('Bravo')
  context.join('Charlie')
  context.join('Delta')

  assert.equal(context.lobby.phase, 'countdown')
  assert.equal(context.lobby.stateMessage().remainingSeconds, 10)
})

test('duplicate nicknames and a fifth player are rejected', () => {
  const context = setupLobby()
  context.join('Alpha')
  const duplicate = context.join('alpha')
  assert.equal(duplicate.messages.at(-1).code, 'nickname_taken')

  context.join('Bravo')
  context.join('Charlie')
  context.join('Delta')
  const fifth = context.join('Echo')
  assert.equal(fifth.messages.at(-1).code, 'lobby_full')
})

test('chat is broadcast to every joined player', () => {
  const context = setupLobby()
  const alpha = context.join('Alpha')
  const bravo = context.join('Bravo')

  alpha.receive({ type: 'chat', text: 'Hello Bravo' })

  assert.equal(alpha.messages.at(-1).message.text, 'Hello Bravo')
  assert.equal(bravo.messages.at(-1).message.text, 'Hello Bravo')
})

test('starting a lobby creates the game, routes input, and handles disconnect victory', () => {
  const context = setupLobby()
  const alpha = context.join('Alpha')
  const bravo = context.join('Bravo')

  assert.equal(context.lobby.startGame(), true)
  assert.equal(alpha.messages.some(message => message.type === 'game_init'), true)
  assert.equal(bravo.messages.some(message => message.type === 'game_init'), true)

  alpha.receive({ type: 'input', seq: 1, keys: 2 })
  assert.equal(context.lobby.game.players.get([...context.lobby.players.keys()][0]).input.right, true)

  alpha.close()
  const gameOver = bravo.messages.find(message => message.type === 'game_over')
  assert.equal(gameOver.winner.nickname, 'Bravo')
  assert.equal(gameOver.reason, 'disconnect')
  context.lobby.destroy()
})
