import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GameRoom,
  INPUT,
  MAP_HEIGHT,
  MAP_WIDTH,
  POWER_UP,
  SPAWN_POSITIONS,
  TILE,
  createMap,
  isPermanentWall,
  isSafeSpawnTile
} from '../game/server/game.js'

const PLAYERS = [
  { id: 'alpha', nickname: 'Alpha' },
  { id: 'bravo', nickname: 'Bravo' }
]

function emptyMap() {
  return createMap({ random: () => 1, blockDensity: 0 })
}

function makeRoom(options = {}) {
  const messages = []
  let now = 0
  const room = new GameRoom({
    players: PLAYERS,
    map: emptyMap(),
    timer: null,
    now: () => now,
    random: () => 1,
    powerUpDropChance: 0,
    broadcast: message => messages.push(message),
    ...options
  })
  room.start()
  return {
    room,
    messages,
    advance(milliseconds) {
      now += milliseconds
      return room.step(milliseconds)
    }
  }
}

function playerState(room, id) {
  return room.snapshot().players.find(player => player.id === id)
}

test('generated map has fixed walls, random blocks, and safe corner exits', () => {
  const map = createMap({ random: () => 0, blockDensity: 1 })
  assert.equal(map.width, 15)
  assert.equal(map.height, 13)

  for (let y = 0; y < MAP_HEIGHT; y += 1) {
    for (let x = 0; x < MAP_WIDTH; x += 1) {
      if (isPermanentWall(x, y)) assert.equal(map.tiles[y][x], TILE.WALL)
      else if (isSafeSpawnTile(x, y)) assert.equal(map.tiles[y][x], TILE.EMPTY)
      else assert.equal(map.tiles[y][x], TILE.BLOCK)
    }
  }

  for (const spawn of SPAWN_POSITIONS) {
    assert.equal(map.tiles[spawn.y][spawn.x], TILE.EMPTY)
  }
})

test('every maximum-density spawn has an escape outside its own initial flame', () => {
  const map = createMap({ random: () => 0, blockDensity: 1 })
  const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]]

  for (const spawn of SPAWN_POSITIONS) {
    const queue = [{ ...spawn }]
    const visited = new Set([`${spawn.x},${spawn.y}`])
    let escaped = false

    while (queue.length > 0 && !escaped) {
      const position = queue.shift()
      const inInitialFlame =
        (position.y === spawn.y && Math.abs(position.x - spawn.x) <= 2) ||
        (position.x === spawn.x && Math.abs(position.y - spawn.y) <= 2)
      if (!inInitialFlame) {
        escaped = true
        break
      }

      for (const [dx, dy] of neighbors) {
        const x = position.x + dx
        const y = position.y + dy
        const key = `${x},${y}`
        if (visited.has(key) || map.tiles[y]?.[x] !== TILE.EMPTY) continue
        visited.add(key)
        queue.push({ x, y })
      }
    }

    assert.equal(escaped, true, `spawn ${spawn.x},${spawn.y} needs a survivable route`)
  }
})

test('initial state and snapshots are complete JSON-safe protocol messages', () => {
  const context = makeRoom()
  const init = context.messages[0]
  assert.equal(init.type, 'game_init')
  assert.equal(init.phase, 'running')
  assert.equal(init.players.length, 2)
  assert.equal(init.rules.inputBits.BOMB, 16)
  assert.equal(init.map.tiles.length, MAP_HEIGHT)

  const snapshot = context.room.snapshot()
  assert.equal(snapshot.type, 'game_state')
  assert.deepEqual(snapshot.bombs, [])
  assert.deepEqual(snapshot.powerUps, [])
  assert.deepEqual(snapshot.explosions, [])
  assert.doesNotThrow(() => JSON.stringify(init))
  assert.doesNotThrow(() => JSON.stringify(snapshot))
})

test('bitmask input moves continuously, rejects stale input, and collides with blocks', () => {
  const map = emptyMap()
  map.tiles[1][4] = TILE.BLOCK
  const context = makeRoom({ map })

  assert.deepEqual(
    context.room.handleMessage('alpha', { type: 'input', seq: 1, keys: INPUT.RIGHT }),
    { ok: true, bombPlaced: false }
  )
  context.advance(1_000)
  const stopped = playerState(context.room, 'alpha')
  assert.ok(stopped.x > 3)
  assert.ok(stopped.x <= 3.181)
  assert.equal(stopped.y, 1)

  assert.deepEqual(
    context.room.handleMessage('alpha', { type: 'input', seq: 1, keys: 0 }),
    { ok: false, error: 'stale_input' }
  )
  context.advance(500)
  assert.equal(playerState(context.room, 'alpha').x, stopped.x)

  context.room.handleMessage('alpha', { type: 'input', seq: 2, keys: INPUT.LEFT })
  context.advance(1_000)
  assert.ok(playerState(context.room, 'alpha').x >= 0.819)
})

test('BOMB bit uses a rising edge and bomb capacity is enforced', () => {
  const context = makeRoom()
  const first = context.room.handleMessage('alpha', {
    type: 'input',
    seq: 1,
    keys: INPUT.BOMB
  })
  assert.equal(first.bombPlaced, true)
  assert.equal(context.room.snapshot().bombs.length, 1)

  context.room.handleMessage('alpha', { type: 'input', seq: 2, keys: INPUT.BOMB | INPUT.RIGHT })
  assert.equal(context.room.snapshot().bombs.length, 1)
  context.room.handleMessage('alpha', { type: 'input', seq: 3, keys: INPUT.RIGHT })
  const pressedAgain = context.room.handleMessage('alpha', {
    type: 'input',
    seq: 4,
    keys: INPUT.RIGHT | INPUT.BOMB
  })
  assert.equal(pressedAgain.bombPlaced, false)
  assert.equal(context.room.snapshot().bombs.length, 1)
})

test('explosion stops at a block, destroys it, and reveals deterministic power-up', () => {
  const map = emptyMap()
  map.tiles[1][4] = TILE.BLOCK
  const randomValues = [0, 0]
  const context = makeRoom({
    map,
    random: () => randomValues.shift() ?? 1,
    powerUpDropChance: 1,
    initialFlameRange: 3,
    bombFuseMs: 100,
    explosionDurationMs: 200
  })

  context.room.handleMessage('alpha', { type: 'place_bomb' })
  context.advance(117)
  const snapshot = context.room.snapshot()
  assert.equal(snapshot.map.tiles[1][4], TILE.EMPTY)
  assert.equal(snapshot.powerUps.length, 1)
  assert.equal(snapshot.powerUps[0].type, POWER_UP.BOMB)
  const cells = snapshot.explosions[0].cells.map(cell => `${cell.x},${cell.y}`)
  assert.ok(cells.includes('4,1'))
  assert.ok(!cells.includes('5,1'))
  assert.ok(!cells.includes('2,2'), 'fixed wall is not part of the flame')
})

test('a flame causes an immediate chain reaction', () => {
  const context = makeRoom({ bombFuseMs: 2_500, explosionDurationMs: 500 })
  const alpha = context.room.players.get('alpha')
  alpha.bombCapacity = 2
  alpha.invulnerableUntil = 10_000

  context.room.handleMessage('alpha', { type: 'place_bomb' })
  context.room.handleMessage('alpha', { type: 'input', seq: 1, keys: INPUT.RIGHT })
  context.advance(680)
  context.room.handleMessage('alpha', { type: 'input', seq: 2, keys: 0 })
  assert.ok(alpha.x > 2.9)
  context.room.handleMessage('alpha', { type: 'place_bomb' })
  assert.equal(context.room.snapshot().bombs.length, 2)

  context.advance(1_837)
  const snapshot = context.room.snapshot()
  assert.equal(snapshot.bombs.length, 0)
  assert.equal(snapshot.explosions.length, 2)
  const explodedEvents = context.messages.filter(
    message => message.type === 'game_event' && message.event === 'bomb_exploded'
  )
  assert.equal(explodedEvents.length, 2)
})

test('a bomb placed inside an active flame explodes on the next simulation step', () => {
  const context = makeRoom({ bombFuseMs: 100, explosionDurationMs: 500 })
  const alpha = context.room.players.get('alpha')
  alpha.invulnerableUntil = 10_000

  context.room.handleMessage('alpha', { type: 'place_bomb' })
  context.advance(117)
  assert.equal(context.room.snapshot().explosions.length, 1)

  context.room.handleMessage('alpha', { type: 'place_bomb' })
  context.advance(17)
  assert.equal(context.room.snapshot().bombs.length, 0)
  assert.equal(context.room.snapshot().explosions.length, 2)
})

test('players lose three lives, respawn invulnerable, then are eliminated', () => {
  const context = makeRoom({
    bombFuseMs: 50,
    explosionDurationMs: 20,
    respawnDelayMs: 20,
    invulnerabilityMs: 20
  })

  for (let life = 2; life >= 0; life -= 1) {
    assert.equal(context.room.handleMessage('alpha', { type: 'place_bomb' }).ok, true)
    context.advance(67)
    let alpha = playerState(context.room, 'alpha')
    assert.equal(alpha.lives, life)
    if (life > 0) {
      assert.equal(alpha.respawning, true)
      context.advance(50)
      alpha = playerState(context.room, 'alpha')
      assert.equal(alpha.alive, true)
      context.advance(34)
    }
  }

  const snapshot = context.room.snapshot()
  assert.equal(snapshot.phase, 'ended')
  assert.equal(playerState(context.room, 'alpha').eliminated, true)
  assert.equal(snapshot.winnerId, 'bravo')
  assert.equal(context.messages.at(-1).type, 'game_over')
  assert.equal(context.messages.at(-1).state.players.find(player => player.id === 'alpha').lives, 0)
})

test('all three mandatory power-ups apply their stat upgrade and are collected once', () => {
  const context = makeRoom()
  const alpha = context.room.players.get('alpha')
  const initialSpeed = alpha.speed

  context.room.powerUps.set('1,1', { id: 'bomb-up', type: POWER_UP.BOMB, x: 1, y: 1 })
  context.room.collectPowerUps()
  assert.equal(alpha.bombCapacity, 2)

  context.room.powerUps.set('1,1', { id: 'flame-up', type: POWER_UP.FLAME, x: 1, y: 1 })
  context.room.collectPowerUps()
  assert.equal(alpha.flameRange, 3)

  context.room.powerUps.set('1,1', { id: 'speed-up', type: POWER_UP.SPEED, x: 1, y: 1 })
  context.room.collectPowerUps()
  assert.ok(alpha.speed > initialSpeed)
  assert.equal(context.room.snapshot().powerUps.length, 0)
})

test('the first three destroyed blocks guarantee all mandatory power-up types', () => {
  const context = makeRoom({ powerUpDropChance: 0 })
  context.room.maybeSpawnPowerUp(3, 1)
  context.room.maybeSpawnPowerUp(4, 1)
  context.room.maybeSpawnPowerUp(5, 1)

  assert.deepEqual(
    new Set(context.room.snapshot().powerUps.map(powerUp => powerUp.type)),
    new Set([POWER_UP.BOMB, POWER_UP.FLAME, POWER_UP.SPEED])
  )
})

test('simultaneous final-life deaths produce a draw', () => {
  const context = makeRoom({ bombFuseMs: 50, explosionDurationMs: 100 })
  const alpha = context.room.players.get('alpha')
  const bravo = context.room.players.get('bravo')
  alpha.lives = 1
  bravo.lives = 1
  bravo.x = alpha.x
  bravo.y = alpha.y

  context.room.handleMessage('alpha', { type: 'place_bomb' })
  context.advance(67)
  const snapshot = context.room.snapshot()
  assert.equal(snapshot.phase, 'ended')
  assert.equal(snapshot.winnerId, null)
  assert.equal(snapshot.reason, 'draw')
  assert.equal(playerState(context.room, 'alpha').eliminated, true)
  assert.equal(playerState(context.room, 'bravo').eliminated, true)
})

test('disconnect eliminates the player and declares the remaining winner', () => {
  const context = makeRoom()
  assert.equal(context.room.disconnectPlayer('alpha'), true)
  assert.equal(context.room.snapshot().phase, 'ended')
  assert.equal(context.room.snapshot().winnerId, 'bravo')
  assert.equal(context.room.snapshot().reason, 'disconnect')
  assert.equal(context.room.disconnectPlayer('alpha'), false)
})

test('automatic state broadcasts are capped at the configured snapshot rate', () => {
  const context = makeRoom({ snapshotRate: 20, tickRate: 60 })
  for (let frame = 0; frame < 60; frame += 1) context.advance(1_000 / 60)
  const states = context.messages.filter(message => message.type === 'game_state')
  assert.ok(states.length >= 19 && states.length <= 20)
  assert.deepEqual(states.map(state => state.sequence), states.map((_, index) => index + 1))
  assert.doesNotThrow(() => states.forEach(state => JSON.stringify(state)))
})

test('a delayed server step coalesces missed snapshots into one latest state', () => {
  const context = makeRoom({ snapshotRate: 20, tickRate: 60 })
  context.advance(1_000)
  const states = context.messages.filter(message => message.type === 'game_state')
  assert.equal(states.length, 1)
  assert.ok(states[0].elapsedMs >= 999)
})

test('constructor validates player count, ids, and mandatory map walls', () => {
  assert.throws(() => new GameRoom({ players: [PLAYERS[0]], timer: null }), /2 to 4 players/)
  assert.throws(() => new GameRoom({
    players: [PLAYERS[0], { id: 'alpha', nickname: 'Other' }],
    timer: null
  }), /unique string id/)

  const invalidMap = emptyMap()
  invalidMap.tiles[0][0] = TILE.EMPTY
  assert.throws(() => new GameRoom({ players: PLAYERS, map: invalidMap, timer: null }), /wall is missing/)
})
