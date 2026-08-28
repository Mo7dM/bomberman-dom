const MAP_WIDTH = 15
const MAP_HEIGHT = 13
const MAX_GAME_PLAYERS = 4
const MIN_GAME_PLAYERS = 2

const TILE = Object.freeze({
  EMPTY: 0,
  WALL: 1,
  BLOCK: 2
})

const POWER_UP = Object.freeze({
  BOMB: 'bomb',
  FLAME: 'flame',
  SPEED: 'speed'
})

const INPUT = Object.freeze({
  LEFT: 1,
  RIGHT: 2,
  UP: 4,
  DOWN: 8,
  BOMB: 16
})

const INPUT_MASK = INPUT.LEFT | INPUT.RIGHT | INPUT.UP | INPUT.DOWN | INPUT.BOMB

const SPAWN_POSITIONS = Object.freeze([
  Object.freeze({ x: 1, y: 1 }),
  Object.freeze({ x: MAP_WIDTH - 2, y: MAP_HEIGHT - 2 }),
  Object.freeze({ x: MAP_WIDTH - 2, y: 1 }),
  Object.freeze({ x: 1, y: MAP_HEIGHT - 2 })
])

const SAFE_SPAWN_TILES = new Set([
  '1,1', '2,1', '1,2', '3,1', '3,2', '1,3', '2,3',
  `${MAP_WIDTH - 2},${MAP_HEIGHT - 2}`,
  `${MAP_WIDTH - 3},${MAP_HEIGHT - 2}`,
  `${MAP_WIDTH - 2},${MAP_HEIGHT - 3}`,
  `${MAP_WIDTH - 4},${MAP_HEIGHT - 2}`, `${MAP_WIDTH - 4},${MAP_HEIGHT - 3}`,
  `${MAP_WIDTH - 2},${MAP_HEIGHT - 4}`, `${MAP_WIDTH - 3},${MAP_HEIGHT - 4}`,
  `${MAP_WIDTH - 2},1`, `${MAP_WIDTH - 3},1`, `${MAP_WIDTH - 2},2`,
  `${MAP_WIDTH - 4},1`, `${MAP_WIDTH - 4},2`, `${MAP_WIDTH - 2},3`, `${MAP_WIDTH - 3},3`,
  `1,${MAP_HEIGHT - 2}`, `2,${MAP_HEIGHT - 2}`, `1,${MAP_HEIGHT - 3}`,
  `3,${MAP_HEIGHT - 2}`, `3,${MAP_HEIGHT - 3}`, `1,${MAP_HEIGHT - 4}`, `2,${MAP_HEIGHT - 4}`
])

const DEFAULT_RULES = Object.freeze({
  tickRate: 60,
  snapshotRate: 20,
  blockDensity: 0.58,
  initialLives: 3,
  initialBombCapacity: 1,
  initialFlameRange: 2,
  initialSpeed: 3,
  speedIncrease: 0.45,
  maxSpeed: 5.25,
  maxBombCapacity: 8,
  maxFlameRange: 8,
  bombFuseMs: 2_500,
  explosionDurationMs: 500,
  respawnDelayMs: 1_000,
  invulnerabilityMs: 2_000,
  powerUpDropChance: 0.35,
  playerRadius: 0.32,
  powerUpRadius: 0.2
})

const DIRECTIONS = Object.freeze([
  Object.freeze({ dx: 1, dy: 0 }),
  Object.freeze({ dx: -1, dy: 0 }),
  Object.freeze({ dx: 0, dy: 1 }),
  Object.freeze({ dx: 0, dy: -1 })
])

function tileKey(x, y) {
  return `${x},${y}`
}

function isInsideMap(x, y) {
  return x >= 0 && x < MAP_WIDTH && y >= 0 && y < MAP_HEIGHT
}

function isPermanentWall(x, y) {
  return x === 0 || y === 0 || x === MAP_WIDTH - 1 || y === MAP_HEIGHT - 1 ||
    (x % 2 === 0 && y % 2 === 0)
}

function isSafeSpawnTile(x, y) {
  return SAFE_SPAWN_TILES.has(tileKey(x, y))
}

function unitRandom(random) {
  const value = Number(random())
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(0.9999999999999999, value))
}

function createMap(options = {}) {
  const random = options.random || Math.random
  const density = Number.isFinite(options.blockDensity)
    ? Math.max(0, Math.min(1, options.blockDensity))
    : DEFAULT_RULES.blockDensity

  const tiles = Array.from({ length: MAP_HEIGHT }, (_, y) => (
    Array.from({ length: MAP_WIDTH }, (_, x) => {
      if (isPermanentWall(x, y)) return TILE.WALL
      if (isSafeSpawnTile(x, y)) return TILE.EMPTY
      return unitRandom(random) < density ? TILE.BLOCK : TILE.EMPTY
    })
  ))

  return {
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
    tiles
  }
}

function cloneAndValidateMap(map) {
  const tiles = Array.isArray(map) ? map : map?.tiles
  if (!Array.isArray(tiles) || tiles.length !== MAP_HEIGHT) {
    throw new TypeError(`Game map must contain ${MAP_HEIGHT} rows.`)
  }

  const clone = tiles.map((row, y) => {
    if (!Array.isArray(row) || row.length !== MAP_WIDTH) {
      throw new TypeError(`Game map row ${y} must contain ${MAP_WIDTH} tiles.`)
    }
    return row.map((tile, x) => {
      if (![TILE.EMPTY, TILE.WALL, TILE.BLOCK].includes(tile)) {
        throw new TypeError(`Invalid tile value at ${x},${y}.`)
      }
      if (isPermanentWall(x, y) && tile !== TILE.WALL) {
        throw new TypeError(`Required wall is missing at ${x},${y}.`)
      }
      if (isSafeSpawnTile(x, y) && tile !== TILE.EMPTY) {
        throw new TypeError(`Spawn safety tile ${x},${y} must be empty.`)
      }
      return tile
    })
  })

  return { width: MAP_WIDTH, height: MAP_HEIGHT, tiles: clone }
}

function publicMap(map, revision = 0) {
  return {
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
    revision,
    tiles: map.tiles.map(row => [...row])
  }
}

function normalizePlayerList(players) {
  const list = players instanceof Map ? [...players.values()] : players
  if (!Array.isArray(list) || list.length < MIN_GAME_PLAYERS || list.length > MAX_GAME_PLAYERS) {
    throw new TypeError(`GameRoom requires ${MIN_GAME_PLAYERS} to ${MAX_GAME_PLAYERS} players.`)
  }

  const ids = new Set()
  return list.map((player, slot) => {
    const id = typeof player?.id === 'string' ? player.id.trim() : ''
    if (!id || ids.has(id)) throw new TypeError('Every game player needs a unique string id.')
    ids.add(id)
    return {
      id,
      nickname: typeof player.nickname === 'string' && player.nickname.trim()
        ? player.nickname.trim().slice(0, 16)
        : `Player ${slot + 1}`,
      slot
    }
  })
}

function finiteRule(value, fallback, minimum, maximum = Number.POSITIVE_INFINITY) {
  if (!Number.isFinite(value)) return fallback
  return Math.max(minimum, Math.min(maximum, value))
}

function makeRules(options) {
  const maxBombCapacity = Math.floor(finiteRule(
    options.maxBombCapacity,
    DEFAULT_RULES.maxBombCapacity,
    1,
    99
  ))
  const maxFlameRange = Math.floor(finiteRule(
    options.maxFlameRange,
    DEFAULT_RULES.maxFlameRange,
    1,
    99
  ))
  const maxSpeed = finiteRule(options.maxSpeed, DEFAULT_RULES.maxSpeed, 0.1, 20)

  return {
    tickRate: finiteRule(options.tickRate, DEFAULT_RULES.tickRate, 1, 240),
    snapshotRate: finiteRule(options.snapshotRate, DEFAULT_RULES.snapshotRate, 1, 60),
    blockDensity: finiteRule(options.blockDensity, DEFAULT_RULES.blockDensity, 0, 1),
    initialLives: Math.floor(finiteRule(options.initialLives, DEFAULT_RULES.initialLives, 1, 99)),
    initialBombCapacity: Math.floor(finiteRule(
      options.initialBombCapacity,
      DEFAULT_RULES.initialBombCapacity,
      1,
      maxBombCapacity
    )),
    initialFlameRange: Math.floor(finiteRule(
      options.initialFlameRange,
      DEFAULT_RULES.initialFlameRange,
      1,
      maxFlameRange
    )),
    initialSpeed: finiteRule(options.initialSpeed, DEFAULT_RULES.initialSpeed, 0.1, maxSpeed),
    speedIncrease: finiteRule(options.speedIncrease, DEFAULT_RULES.speedIncrease, 0.01, 5),
    maxSpeed,
    maxBombCapacity,
    maxFlameRange,
    bombFuseMs: finiteRule(options.bombFuseMs, DEFAULT_RULES.bombFuseMs, 1),
    explosionDurationMs: finiteRule(
      options.explosionDurationMs,
      DEFAULT_RULES.explosionDurationMs,
      1
    ),
    respawnDelayMs: finiteRule(options.respawnDelayMs, DEFAULT_RULES.respawnDelayMs, 0),
    invulnerabilityMs: finiteRule(
      options.invulnerabilityMs,
      DEFAULT_RULES.invulnerabilityMs,
      0
    ),
    powerUpDropChance: finiteRule(
      options.powerUpDropChance,
      DEFAULT_RULES.powerUpDropChance,
      0,
      1
    ),
    playerRadius: finiteRule(options.playerRadius, DEFAULT_RULES.playerRadius, 0.1, 0.49),
    powerUpRadius: finiteRule(options.powerUpRadius, DEFAULT_RULES.powerUpRadius, 0.05, 0.49)
  }
}

class GameRoom {
  constructor(options = {}) {
    const playerList = normalizePlayerList(options.players)
    if (options.broadcast !== undefined && typeof options.broadcast !== 'function') {
      throw new TypeError('GameRoom broadcast must be a function.')
    }
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new TypeError('GameRoom now must be a function.')
    }
    if (options.random !== undefined && typeof options.random !== 'function') {
      throw new TypeError('GameRoom random must be a function.')
    }

    this.rules = makeRules(options)
    this.random = options.random || Math.random
    this.now = options.now || Date.now
    this.broadcast = options.broadcast || (() => {})
    this.map = options.map
      ? cloneAndValidateMap(options.map)
      : createMap({ random: this.random, blockDensity: this.rules.blockDensity })
    this.mapRevision = 0
    this.phase = 'ready'
    this.winnerId = null
    this.gameOverReason = null
    this.destroyed = false

    const currentTime = Number(this.now())
    this.simTime = Number.isFinite(currentTime) ? currentTime : 0
    this.startedAt = null
    this.lastWallTime = this.simTime
    this.accumulatorMs = 0
    this.fixedStepMs = 1_000 / this.rules.tickRate
    this.snapshotIntervalMs = 1_000 / this.rules.snapshotRate
    this.lastSnapshotAt = this.simTime
    this.snapshotSequence = 0

    this.players = new Map(playerList.map(player => {
      const spawn = SPAWN_POSITIONS[player.slot]
      return [player.id, {
        ...player,
        spawn: { ...spawn },
        x: spawn.x,
        y: spawn.y,
        facing: 'down',
        lives: this.rules.initialLives,
        alive: true,
        respawning: false,
        eliminated: false,
        disconnected: false,
        respawnAt: null,
        invulnerableUntil: this.simTime,
        bombCapacity: this.rules.initialBombCapacity,
        flameRange: this.rules.initialFlameRange,
        speed: Math.min(this.rules.initialSpeed, this.rules.maxSpeed),
        input: { left: false, right: false, up: false, down: false },
        inputKeys: 0,
        lastInputSequence: -1
      }]
    }))

    this.bombs = new Map()
    this.powerUps = new Map()
    this.explosions = new Map()
    this.nextBombId = 1
    this.nextPowerUpId = 1
    this.nextExplosionId = 1
    // The first three destroyed blocks always demonstrate the three mandatory
    // power-up types. Every later block uses the configured random drop chance.
    this.guaranteedPowerUps = [POWER_UP.BOMB, POWER_UP.FLAME, POWER_UP.SPEED]

    this.timerApi = options.timer === null || options.timer === false
      ? null
      : options.timer || {
        setInterval: (handler, milliseconds) => setInterval(handler, milliseconds),
        clearInterval: handle => clearInterval(handle)
      }
    this.timerHandle = null

    if (options.autoStart) this.start()
  }

  start() {
    if (this.destroyed || this.phase !== 'ready') return false

    const currentTime = Number(this.now())
    if (Number.isFinite(currentTime)) this.simTime = currentTime
    this.startedAt = this.simTime
    this.lastWallTime = this.simTime
    this.lastSnapshotAt = this.simTime
    this.phase = 'running'
    this.broadcast(this.initialState())

    if (this.timerApi) {
      this.timerHandle = this.timerApi.setInterval(
        () => this.step({ now: this.now() }),
        this.fixedStepMs
      )
      if (typeof this.timerHandle?.unref === 'function') this.timerHandle.unref()
    }
    return true
  }

  handleMessage(playerId, rawMessage) {
    const player = this.players.get(playerId)
    if (!player) return { ok: false, error: 'unknown_player' }
    if (this.phase !== 'running') return { ok: false, error: 'game_not_running' }
    if (player.eliminated || player.disconnected) return { ok: false, error: 'player_eliminated' }

    let message = rawMessage
    if (typeof rawMessage === 'string') {
      try {
        message = JSON.parse(rawMessage)
      } catch {
        return { ok: false, error: 'invalid_json' }
      }
    }
    if (!message || typeof message !== 'object') return { ok: false, error: 'invalid_message' }

    if (message.type === 'input') return this.applyBitmaskInput(player, message)
    if (message.type === 'player_input') return this.applyObjectInput(player, message)
    if (message.type === 'place_bomb') {
      return this.placeBomb(player) ? { ok: true } : { ok: false, error: 'bomb_not_available' }
    }
    return { ok: false, error: 'unknown_message' }
  }

  applyBitmaskInput(player, message) {
    if (!Number.isInteger(message.keys) || message.keys < 0 || message.keys > INPUT_MASK) {
      return { ok: false, error: 'invalid_input' }
    }
    const sequence = message.seq
    if (sequence !== undefined) {
      if (!Number.isSafeInteger(sequence) || sequence < 0) {
        return { ok: false, error: 'invalid_sequence' }
      }
      if (sequence <= player.lastInputSequence) return { ok: false, error: 'stale_input' }
      player.lastInputSequence = sequence
    }

    const previousKeys = player.inputKeys
    const keys = message.keys
    player.inputKeys = keys
    player.input = {
      left: Boolean(keys & INPUT.LEFT),
      right: Boolean(keys & INPUT.RIGHT),
      up: Boolean(keys & INPUT.UP),
      down: Boolean(keys & INPUT.DOWN)
    }

    const bombRisingEdge = Boolean(keys & INPUT.BOMB) && !(previousKeys & INPUT.BOMB)
    const bombPlaced = bombRisingEdge ? this.placeBomb(player) : false
    return { ok: true, bombPlaced }
  }

  applyObjectInput(player, message) {
    const input = message.input
    if (!input || typeof input !== 'object') return { ok: false, error: 'invalid_input' }
    const sequence = message.sequence ?? message.seq
    if (sequence !== undefined) {
      if (!Number.isSafeInteger(sequence) || sequence < 0) {
        return { ok: false, error: 'invalid_sequence' }
      }
      if (sequence <= player.lastInputSequence) return { ok: false, error: 'stale_input' }
      player.lastInputSequence = sequence
    }

    const keys = (input.left === true ? INPUT.LEFT : 0) |
      (input.right === true ? INPUT.RIGHT : 0) |
      (input.up === true ? INPUT.UP : 0) |
      (input.down === true ? INPUT.DOWN : 0) |
      (input.bomb === true ? INPUT.BOMB : 0)
    return this.applyBitmaskInput(player, { keys })
  }

  disconnectPlayer(playerId) {
    const player = this.players.get(playerId)
    if (!player || player.disconnected) return false

    player.disconnected = true
    player.eliminated = true
    player.alive = false
    player.respawning = false
    player.respawnAt = null
    player.lives = 0
    this.clearPlayerInput(player)
    this.emitEvent('player_disconnected', { playerId })
    this.checkGameOver('disconnect')
    if (this.phase === 'running') this.broadcastSnapshot()
    return true
  }

  step(deltaOrOptions) {
    if (this.phase !== 'running' || this.destroyed) return this.snapshot()

    let deltaMs
    if (typeof deltaOrOptions === 'number') {
      deltaMs = deltaOrOptions
      this.lastWallTime += Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0
    } else if (deltaOrOptions && Number.isFinite(deltaOrOptions.deltaMs)) {
      deltaMs = Math.max(0, deltaOrOptions.deltaMs)
      this.lastWallTime += deltaMs
    } else {
      const wallTime = Number(deltaOrOptions?.now ?? this.now())
      deltaMs = Number.isFinite(wallTime) ? Math.max(0, wallTime - this.lastWallTime) : 0
      if (Number.isFinite(wallTime)) this.lastWallTime = wallTime
    }

    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return this.snapshot()
    this.accumulatorMs += deltaMs
    let snapshotDue = false

    while (this.accumulatorMs + 1e-9 >= this.fixedStepMs && this.phase === 'running') {
      this.accumulatorMs -= this.fixedStepMs
      this.simTime += this.fixedStepMs
      this.update(this.fixedStepMs / 1_000)
      if (this.phase === 'running' &&
          this.simTime - this.lastSnapshotAt + 1e-9 >= this.snapshotIntervalMs) {
        const intervals = Math.floor(
          (this.simTime - this.lastSnapshotAt + 1e-9) / this.snapshotIntervalMs
        )
        this.lastSnapshotAt += intervals * this.snapshotIntervalMs
        snapshotDue = true
      }
    }
    if (snapshotDue && this.phase === 'running') this.broadcastSnapshot()
    return this.snapshot()
  }

  update(deltaSeconds) {
    this.removeExpiredExplosions()
    this.respawnPlayers()
    this.damagePlayersInActiveExplosions()
    if (this.phase !== 'running') return

    this.movePlayers(deltaSeconds)
    this.collectPowerUps()
    this.refreshBombPassThrough()
    this.explodeDueBombs()
    this.damagePlayersInActiveExplosions()
    this.checkGameOver()
  }

  movePlayers(deltaSeconds) {
    for (const player of this.players.values()) {
      if (!player.alive || player.eliminated || player.disconnected) continue

      let dx = Number(player.input.right) - Number(player.input.left)
      let dy = Number(player.input.down) - Number(player.input.up)
      if (dx === 0 && dy === 0) continue

      if (dx !== 0 && dy !== 0) {
        const diagonalScale = 1 / Math.sqrt(2)
        dx *= diagonalScale
        dy *= diagonalScale
      }

      if (Math.abs(dx) >= Math.abs(dy) && dx !== 0) player.facing = dx > 0 ? 'right' : 'left'
      else if (dy !== 0) player.facing = dy > 0 ? 'down' : 'up'

      const totalX = dx * player.speed * deltaSeconds
      const totalY = dy * player.speed * deltaSeconds
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(totalX), Math.abs(totalY)) / 0.1))
      const stepX = totalX / steps
      const stepY = totalY / steps

      for (let index = 0; index < steps; index += 1) {
        if (stepX !== 0 && this.canPlayerOccupy(player, player.x + stepX, player.y)) {
          player.x += stepX
        }
        if (stepY !== 0 && this.canPlayerOccupy(player, player.x, player.y + stepY)) {
          player.y += stepY
        }
      }
    }
  }

  canPlayerOccupy(player, x, y) {
    const radius = this.rules.playerRadius
    const minX = Math.floor(x - radius + 0.5)
    const maxX = Math.floor(x + radius + 0.5)
    const minY = Math.floor(y - radius + 0.5)
    const maxY = Math.floor(y + radius + 0.5)

    for (let tileY = minY; tileY <= maxY; tileY += 1) {
      for (let tileX = minX; tileX <= maxX; tileX += 1) {
        if (!isInsideMap(tileX, tileY) || this.map.tiles[tileY][tileX] !== TILE.EMPTY) return false
      }
    }

    for (const bomb of this.bombs.values()) {
      if (bomb.passThroughPlayers.has(player.id)) continue
      if (this.playerOverlapsTileAt(x, y, bomb.x, bomb.y)) return false
    }
    return true
  }

  playerOverlapsTileAt(playerX, playerY, tileX, tileY) {
    const radius = this.rules.playerRadius
    return Math.abs(playerX - tileX) < 0.5 + radius &&
      Math.abs(playerY - tileY) < 0.5 + radius
  }

  placeBomb(playerOrId) {
    const player = typeof playerOrId === 'string' ? this.players.get(playerOrId) : playerOrId
    if (!player || this.phase !== 'running' || !player.alive ||
        player.eliminated || player.disconnected) return false

    let activeBombs = 0
    for (const bomb of this.bombs.values()) {
      if (bomb.ownerId === player.id) activeBombs += 1
    }
    if (activeBombs >= player.bombCapacity) return false

    const x = Math.round(player.x)
    const y = Math.round(player.y)
    if (!isInsideMap(x, y) || this.map.tiles[y][x] !== TILE.EMPTY) return false
    if ([...this.bombs.values()].some(bomb => bomb.x === x && bomb.y === y)) return false

    const bomb = {
      id: `bomb-${this.nextBombId++}`,
      ownerId: player.id,
      x,
      y,
      range: player.flameRange,
      placedAt: this.simTime,
      explodeAt: this.simTime + this.rules.bombFuseMs,
      passThroughPlayers: new Set()
    }
    for (const candidate of this.players.values()) {
      if (candidate.alive && this.playerOverlapsTileAt(candidate.x, candidate.y, x, y)) {
        bomb.passThroughPlayers.add(candidate.id)
      }
    }
    this.bombs.set(bomb.id, bomb)
    const insideActiveFlame = [...this.explosions.values()].some(explosion =>
      explosion.cells.some(cell => cell.x === x && cell.y === y)
    )
    if (insideActiveFlame) bomb.explodeAt = this.simTime
    this.emitEvent('bomb_placed', {
      bomb: this.publicBomb(bomb)
    })
    return true
  }

  refreshBombPassThrough() {
    for (const bomb of this.bombs.values()) {
      for (const playerId of [...bomb.passThroughPlayers]) {
        const player = this.players.get(playerId)
        if (!player || !player.alive ||
            !this.playerOverlapsTileAt(player.x, player.y, bomb.x, bomb.y)) {
          bomb.passThroughPlayers.delete(playerId)
        }
      }
    }
  }

  explodeDueBombs() {
    const dueIds = [...this.bombs.values()]
      .filter(bomb => bomb.explodeAt <= this.simTime + 1e-9)
      .sort((a, b) => a.explodeAt - b.explodeAt || a.id.localeCompare(b.id))
      .map(bomb => bomb.id)
    if (dueIds.length === 0) return

    const queue = [...dueIds]
    const queued = new Set(queue)
    const destroyedBlocks = []

    while (queue.length > 0) {
      const bombId = queue.shift()
      const bomb = this.bombs.get(bombId)
      if (!bomb) continue
      this.bombs.delete(bombId)

      const cells = this.calculateExplosionCells(bomb, destroyedBlocks)
      for (const cell of cells) {
        const existingPowerUp = this.powerUps.get(tileKey(cell.x, cell.y))
        if (existingPowerUp) {
          this.powerUps.delete(tileKey(cell.x, cell.y))
          this.emitEvent('powerup_destroyed', { powerUpId: existingPowerUp.id })
        }
        for (const candidate of this.bombs.values()) {
          if (candidate.x === cell.x && candidate.y === cell.y && !queued.has(candidate.id)) {
            queued.add(candidate.id)
            queue.push(candidate.id)
          }
        }
      }

      const explosion = {
        id: `explosion-${this.nextExplosionId++}`,
        ownerId: bomb.ownerId,
        cells,
        startedAt: this.simTime,
        expiresAt: this.simTime + this.rules.explosionDurationMs
      }
      this.explosions.set(explosion.id, explosion)
      this.emitEvent('bomb_exploded', {
        bombId: bomb.id,
        ownerId: bomb.ownerId,
        explosion: this.publicExplosion(explosion)
      })
    }

    for (const block of destroyedBlocks) this.maybeSpawnPowerUp(block.x, block.y)
  }

  calculateExplosionCells(bomb, destroyedBlocks) {
    const cells = [{ x: bomb.x, y: bomb.y }]
    for (const direction of DIRECTIONS) {
      for (let distance = 1; distance <= bomb.range; distance += 1) {
        const x = bomb.x + direction.dx * distance
        const y = bomb.y + direction.dy * distance
        if (!isInsideMap(x, y) || this.map.tiles[y][x] === TILE.WALL) break

        cells.push({ x, y })
        if (this.map.tiles[y][x] === TILE.BLOCK) {
          this.map.tiles[y][x] = TILE.EMPTY
          this.mapRevision += 1
          destroyedBlocks.push({ x, y })
          this.emitEvent('block_destroyed', { x, y, mapRevision: this.mapRevision })
          break
        }
      }
    }
    return cells
  }

  maybeSpawnPowerUp(x, y) {
    const types = [POWER_UP.BOMB, POWER_UP.FLAME, POWER_UP.SPEED]
    const guaranteedType = this.guaranteedPowerUps.shift()
    if (!guaranteedType && unitRandom(this.random) >= this.rules.powerUpDropChance) return null
    const type = guaranteedType || types[Math.floor(unitRandom(this.random) * types.length)]
    const powerUp = {
      id: `powerup-${this.nextPowerUpId++}`,
      type,
      x,
      y
    }
    this.powerUps.set(tileKey(x, y), powerUp)
    this.emitEvent('powerup_spawned', { powerUp: { ...powerUp } })
    return powerUp
  }

  collectPowerUps() {
    for (const player of this.players.values()) {
      if (!player.alive || player.eliminated || player.disconnected) continue
      for (const [key, powerUp] of this.powerUps) {
        const distance = Math.hypot(player.x - powerUp.x, player.y - powerUp.y)
        if (distance > this.rules.playerRadius + this.rules.powerUpRadius) continue

        this.powerUps.delete(key)
        if (powerUp.type === POWER_UP.BOMB) {
          player.bombCapacity = Math.min(this.rules.maxBombCapacity, player.bombCapacity + 1)
        } else if (powerUp.type === POWER_UP.FLAME) {
          player.flameRange = Math.min(this.rules.maxFlameRange, player.flameRange + 1)
        } else if (powerUp.type === POWER_UP.SPEED) {
          player.speed = Math.min(this.rules.maxSpeed, player.speed + this.rules.speedIncrease)
        }
        this.emitEvent('powerup_collected', {
          playerId: player.id,
          powerUp: { ...powerUp }
        })
      }
    }
  }

  removeExpiredExplosions() {
    for (const [id, explosion] of this.explosions) {
      if (explosion.expiresAt <= this.simTime + 1e-9) this.explosions.delete(id)
    }
  }

  damagePlayersInActiveExplosions() {
    if (this.explosions.size === 0) return
    for (const player of this.players.values()) {
      if (!player.alive || player.eliminated || player.disconnected ||
          player.invulnerableUntil > this.simTime) continue

      let hit = false
      for (const explosion of this.explosions.values()) {
        if (explosion.cells.some(cell => this.playerOverlapsTileAt(
          player.x,
          player.y,
          cell.x,
          cell.y
        ))) {
          hit = true
          break
        }
      }
      if (hit) this.damagePlayer(player)
    }
  }

  damagePlayer(player) {
    player.lives = Math.max(0, player.lives - 1)
    player.alive = false
    this.clearPlayerInput(player)

    if (player.lives === 0) {
      player.eliminated = true
      player.respawning = false
      player.respawnAt = null
      this.emitEvent('player_eliminated', { playerId: player.id })
    } else {
      player.respawning = true
      player.respawnAt = this.simTime + this.rules.respawnDelayMs
      player.x = player.spawn.x
      player.y = player.spawn.y
      this.emitEvent('player_hit', {
        playerId: player.id,
        lives: player.lives,
        respawnInMs: this.rules.respawnDelayMs
      })
    }
  }

  respawnPlayers() {
    for (const player of this.players.values()) {
      if (!player.respawning || player.respawnAt > this.simTime + 1e-9) continue
      player.respawning = false
      player.respawnAt = null
      player.alive = true
      player.x = player.spawn.x
      player.y = player.spawn.y
      player.invulnerableUntil = this.simTime + this.rules.invulnerabilityMs
      for (const bomb of this.bombs.values()) {
        if (this.playerOverlapsTileAt(player.x, player.y, bomb.x, bomb.y)) {
          bomb.passThroughPlayers.add(player.id)
        }
      }
      this.emitEvent('player_respawned', {
        playerId: player.id,
        invulnerableForMs: this.rules.invulnerabilityMs
      })
    }
  }

  clearPlayerInput(player) {
    player.input = { left: false, right: false, up: false, down: false }
    player.inputKeys = 0
  }

  checkGameOver(reason = null) {
    if (this.phase !== 'running') return false
    const contenders = [...this.players.values()].filter(
      player => !player.eliminated && !player.disconnected
    )
    if (contenders.length > 1) return false

    this.phase = 'ended'
    this.winnerId = contenders[0]?.id || null
    this.gameOverReason = contenders.length === 0 ? 'draw' : (reason || 'last_player')
    for (const player of this.players.values()) this.clearPlayerInput(player)
    this.stopTimer()

    const winner = contenders[0]
      ? { id: contenders[0].id, nickname: contenders[0].nickname }
      : null
    this.broadcastSnapshot()
    this.broadcast({
      type: 'game_over',
      serverTime: this.simTime,
      winnerId: this.winnerId,
      winner,
      reason: this.gameOverReason,
      players: this.publicPlayers(),
      state: this.snapshot()
    })
    return true
  }

  initialState() {
    return {
      type: 'game_init',
      protocolVersion: 1,
      phase: this.phase,
      serverTime: this.simTime,
      map: publicMap(this.map, this.mapRevision),
      spawns: SPAWN_POSITIONS.map(spawn => ({ ...spawn })),
      rules: {
        tickRate: this.rules.tickRate,
        snapshotRate: this.rules.snapshotRate,
        initialLives: this.rules.initialLives,
        bombFuseMs: this.rules.bombFuseMs,
        explosionDurationMs: this.rules.explosionDurationMs,
        respawnDelayMs: this.rules.respawnDelayMs,
        invulnerabilityMs: this.rules.invulnerabilityMs,
        inputBits: { ...INPUT }
      },
      players: this.publicPlayers(),
      bombs: [],
      powerUps: [],
      explosions: []
    }
  }

  snapshot() {
    return {
      type: 'game_state',
      sequence: this.snapshotSequence,
      phase: this.phase,
      serverTime: this.simTime,
      elapsedMs: this.startedAt === null ? 0 : Math.max(0, this.simTime - this.startedAt),
      map: publicMap(this.map, this.mapRevision),
      players: this.publicPlayers(),
      bombs: [...this.bombs.values()].map(bomb => this.publicBomb(bomb)),
      powerUps: [...this.powerUps.values()].map(powerUp => ({ ...powerUp })),
      explosions: [...this.explosions.values()].map(explosion => this.publicExplosion(explosion)),
      winnerId: this.winnerId,
      reason: this.gameOverReason
    }
  }

  publicPlayers() {
    return [...this.players.values()].map(player => {
      let activeBombs = 0
      for (const bomb of this.bombs.values()) {
        if (bomb.ownerId === player.id) activeBombs += 1
      }
      return {
        id: player.id,
        nickname: player.nickname,
        slot: player.slot,
        spawn: { ...player.spawn },
        x: player.x,
        y: player.y,
        facing: player.facing,
        lives: player.lives,
        alive: player.alive,
        respawning: player.respawning,
        eliminated: player.eliminated,
        disconnected: player.disconnected,
        invulnerable: player.alive && player.invulnerableUntil > this.simTime,
        bombCapacity: player.bombCapacity,
        maxBombs: player.bombCapacity,
        activeBombs,
        flameRange: player.flameRange,
        bombRange: player.flameRange,
        speed: player.speed
      }
    })
  }

  publicBomb(bomb) {
    return {
      id: bomb.id,
      ownerId: bomb.ownerId,
      x: bomb.x,
      y: bomb.y,
      range: bomb.range,
      placedAt: bomb.placedAt,
      explodeAt: bomb.explodeAt,
      fuseRemainingMs: Math.max(0, bomb.explodeAt - this.simTime)
    }
  }

  publicExplosion(explosion) {
    return {
      id: explosion.id,
      ownerId: explosion.ownerId,
      cells: explosion.cells.map(cell => ({ ...cell })),
      startedAt: explosion.startedAt,
      expiresAt: explosion.expiresAt,
      remainingMs: Math.max(0, explosion.expiresAt - this.simTime)
    }
  }

  emitEvent(event, details = {}) {
    this.broadcast({
      type: 'game_event',
      event,
      serverTime: this.simTime,
      ...details
    })
  }

  broadcastSnapshot() {
    this.snapshotSequence += 1
    this.broadcast(this.snapshot())
  }

  stopTimer() {
    if (this.timerHandle === null || !this.timerApi) return
    this.timerApi.clearInterval(this.timerHandle)
    this.timerHandle = null
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.stopTimer()
    for (const player of this.players.values()) this.clearPlayerInput(player)
  }
}

export {
  GameRoom,
  TILE,
  POWER_UP,
  INPUT,
  MAP_WIDTH,
  MAP_HEIGHT,
  MIN_GAME_PLAYERS,
  MAX_GAME_PLAYERS,
  SPAWN_POSITIONS,
  DEFAULT_RULES,
  createMap,
  isInsideMap,
  isPermanentWall,
  isSafeSpawnTile
}
