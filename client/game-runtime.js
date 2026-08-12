/**
 * High-performance DOM runtime for the Bomberman arena.
 *
 * The virtual DOM owns the page shell. This runtime owns only the contents of
 * the arena layers and updates moving entities directly inside one
 * requestAnimationFrame loop.
 *
 * Expected GamePage shell:
 *
 *   #game-arena[data-game-arena]
 *     #game-map[data-game-map]
 *     #game-powerups-layer[data-game-layer="powerups"]
 *     #game-bombs-layer[data-game-layer="bombs"]
 *     #game-explosions-layer[data-game-layer="explosions"]
 *     #game-players-layer[data-game-layer="players"]
 *
 * Optional HUD hooks:
 *
 *   #game-fps[data-game-fps]
 *   #game-status[data-game-status]
 *   #game-over[data-game-over]
 *   #game-hud-list[data-game-hud-list]
 *   [data-player-hud][data-player-id="..."]
 *     [data-hud-name] [data-hud-lives] [data-hud-bombs]
 *     [data-hud-range] [data-hud-speed] [data-hud-status]
 */

const INPUT_BITS = Object.freeze({
  LEFT: 1,
  RIGHT: 2,
  UP: 4,
  DOWN: 8,
  BOMB: 16
})

const KEY_BITS = Object.freeze({
  ArrowLeft: INPUT_BITS.LEFT,
  KeyA: INPUT_BITS.LEFT,
  ArrowRight: INPUT_BITS.RIGHT,
  KeyD: INPUT_BITS.RIGHT,
  ArrowUp: INPUT_BITS.UP,
  KeyW: INPUT_BITS.UP,
  ArrowDown: INPUT_BITS.DOWN,
  KeyS: INPUT_BITS.DOWN,
  Space: INPUT_BITS.BOMB
})

const LAYER_SELECTORS = Object.freeze({
  map: '#game-map, [data-game-map]',
  powerUps: '#game-powerups-layer, [data-game-layer="powerups"]',
  bombs: '#game-bombs-layer, [data-game-layer="bombs"]',
  explosions: '#game-explosions-layer, [data-game-layer="explosions"]',
  players: '#game-players-layer, [data-game-layer="players"]'
})

const MAX_SNAPSHOTS = 90
const MAX_CLOCK_SAMPLES = 120
const DEFAULT_INTERPOLATION_DELAY = 100
const MAX_MAP_SIDE = 128
const PLAYER_COLORS = ['#38bdf8', '#fb7185', '#4ade80', '#c084fc']
const MIN_MOVEMENT_TAP_MS = 40

function finiteNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function positiveInteger(value, fallback = 0) {
  const number = Math.floor(finiteNumber(value, fallback))
  return number > 0 ? number : fallback
}

function localNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

function entityId(entity, index, prefix) {
  const value = entity?.id ?? entity?.bombId ?? entity?.powerUpId ?? entity?.explosionId
  if (value !== undefined && value !== null && value !== '') return String(value)

  const position = readPosition(entity)
  const owner = entity?.ownerId ?? entity?.playerId ?? ''
  return `${prefix}:${owner}:${position.x}:${position.y}:${index}`
}

function readPosition(entity) {
  return {
    x: finiteNumber(entity?.x ?? entity?.position?.x),
    y: finiteNumber(entity?.y ?? entity?.position?.y)
  }
}

function setText(node, value) {
  if (!node) return
  const text = String(value ?? '')
  if (node.textContent !== text) node.textContent = text
}

function setTransform(node, x, y) {
  if (!node) return
  const transform = `translate3d(${x * 100}%, ${y * 100}%, 0)`
  if (node.style.transform !== transform) node.style.transform = transform
}

function setEntitySize(node, mapWidth, mapHeight) {
  if (!node || !mapWidth || !mapHeight) return
  const width = `${100 / mapWidth}%`
  const height = `${100 / mapHeight}%`
  if (node.style.width !== width) node.style.width = width
  if (node.style.height !== height) node.style.height = height
}

function normalizePowerUpType(value) {
  const type = String(value ?? 'unknown').trim().toLowerCase().replace(/[_\s]+/g, '-')
  const aliases = {
    bombs: 'bomb',
    flame: 'flame',
    flames: 'flame',
    speed: 'speed',
    'bomb-push': 'bomb-push',
    'bomb-pass': 'bomb-pass',
    'block-pass': 'block-pass',
    detonator: 'detonator',
    '1-up': 'one-up',
    oneup: 'one-up'
  }
  return aliases[type] || (type || 'unknown')
}

function powerUpLabel(type) {
  const labels = {
    bomb: 'Extra bomb',
    flame: 'Longer flame',
    speed: 'Speed boost',
    'bomb-push': 'Bomb push',
    'bomb-pass': 'Bomb pass',
    'block-pass': 'Block pass',
    detonator: 'Detonator',
    'one-up': 'Extra life'
  }
  return labels[type] || 'Power-up'
}

function tileType(tile) {
  const raw = tile && typeof tile === 'object'
    ? tile.type ?? tile.kind ?? tile.tile
    : tile

  if (raw === 1) return 'wall'
  if (raw === 2) return 'block'
  if (raw === 0 || raw === null || raw === undefined) return 'floor'

  const value = String(raw).trim().toLowerCase()
  if (['wall', 'solid', 'indestructible', 'indestructible-wall'].includes(value)) return 'wall'
  if (['block', 'crate', 'destructible', 'destructible-block'].includes(value)) return 'block'
  return 'floor'
}

function flattenTiles(map, width, height) {
  const source = Array.isArray(map?.tiles) ? map.tiles : []
  const flat = new Array(width * height)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = Array.isArray(source[y]) ? source[y][x] : source[y * width + x]
      flat[y * width + x] = tileType(value)
    }
  }

  return flat
}

function normalizeMap(map) {
  const width = positiveInteger(map?.width)
  const height = positiveInteger(map?.height)
  if (!width || !height || width > MAX_MAP_SIDE || height > MAX_MAP_SIDE) return null

  return {
    width,
    height,
    tiles: flattenTiles(map, width, height)
  }
}

function queryFrom(root, selector) {
  if (!root) return null
  if (typeof root.matches === 'function' && root.matches(selector)) return root
  return typeof root.querySelector === 'function' ? root.querySelector(selector) : null
}

function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false
  const tagName = target.tagName?.toLowerCase()
  if (['input', 'textarea', 'select', 'button', 'a'].includes(tagName) || target.isContentEditable) {
    return true
  }
  return typeof target.closest === 'function' && Boolean(
    target.closest('input, textarea, select, button, a, [contenteditable="true"]')
  )
}

function formatSpeed(value) {
  const speed = finiteNumber(value, 1)
  return Number.isInteger(speed) ? String(speed) : speed.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function createGameRuntime(options = {}) {
  if (typeof options.send !== 'function') {
    throw new TypeError('createGameRuntime requires a send(message) callback')
  }

  const root = options.root ?? (typeof document !== 'undefined' ? document : null)
  const interpolationDelay = Math.max(0, finiteNumber(
    options.interpolationDelay,
    DEFAULT_INTERPOLATION_DELAY
  ))
  const autoStart = options.autoStart !== false

  let localPlayerId = options.localPlayerId == null ? null : String(options.localPlayerId)
  let running = false
  let inputAttached = false
  let gameInitialized = false
  let gameEnded = false
  let frameHandle = null
  let dom = null
  let currentMap = null
  let mapDirty = false
  let mapTileNodes = []
  let mapTileTypes = []
  let snapshots = []
  let lastDiscreteSnapshot = null
  let nextExplosionExpiry = null
  let clockSamples = []
  let clockOffset = null
  let inputSequence = 0
  let currentInputMask = 0
  let lastAttemptedInputMask = 0
  let pressedCodes = new Set()
  let movementInputStartedAt = null
  let inputReleaseTimer = null
  let fps = 0
  let fpsWindowStarted = 0
  let fpsFrameCount = 0
  let lastDisplayedFps = null

  const playerMetadata = new Map()
  const playerNodes = new Map()
  const bombNodes = new Map()
  const powerUpNodes = new Map()
  const explosionNodes = new Map()
  const hudRows = new Map()
  const generatedHudRows = new Set()

  function requestNextFrame() {
    if (!running || typeof requestAnimationFrame !== 'function') return
    frameHandle = requestAnimationFrame(frame)
  }

  function cancelFrame() {
    if (frameHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frameHandle)
    }
    frameHandle = null
  }

  function clearNodeCache(cache, remove = true) {
    if (remove) {
      cache.forEach(node => node.remove())
    }
    cache.clear()
  }

  function clearDomReferences() {
    clearNodeCache(playerNodes, false)
    clearNodeCache(bombNodes, false)
    clearNodeCache(powerUpNodes, false)
    clearNodeCache(explosionNodes, false)
    hudRows.clear()
    generatedHudRows.clear()
    mapTileNodes = []
    mapTileTypes = []
    lastDiscreteSnapshot = null
    dom = null
    mapDirty = Boolean(currentMap)
  }

  function bindDom() {
    if (dom?.arena?.isConnected) return true
    if (dom) clearDomReferences()

    const arena = queryFrom(root, '#game-arena, [data-game-arena]')
    if (!arena) return false

    const map = queryFrom(arena, LAYER_SELECTORS.map)
    const powerUps = queryFrom(arena, LAYER_SELECTORS.powerUps)
    const bombs = queryFrom(arena, LAYER_SELECTORS.bombs)
    const explosions = queryFrom(arena, LAYER_SELECTORS.explosions)
    const players = queryFrom(arena, LAYER_SELECTORS.players)

    if (!map || !powerUps || !bombs || !explosions || !players) return false

    dom = {
      arena,
      map,
      powerUps,
      bombs,
      explosions,
      players,
      fps: queryFrom(root, '#game-fps, [data-game-fps]'),
      status: queryFrom(root, '#game-status, [data-game-status]'),
      gameOver: queryFrom(root, '#game-over, [data-game-over]'),
      hudList: queryFrom(root, '#game-hud-list, [data-game-hud-list]')
    }

    mapDirty = Boolean(currentMap)
    return true
  }

  function applyMap() {
    if (!dom || !currentMap) return

    const { width, height, tiles } = currentMap
    dom.arena.style.setProperty('--map-width', String(width))
    dom.arena.style.setProperty('--map-height', String(height))
    dom.map.style.gridTemplateColumns = `repeat(${width}, minmax(0, 1fr))`
    dom.map.style.gridTemplateRows = `repeat(${height}, minmax(0, 1fr))`

    if (mapTileNodes.length !== tiles.length) {
      const documentRef = dom.map.ownerDocument
      const fragment = documentRef.createDocumentFragment()
      mapTileNodes = new Array(tiles.length)
      mapTileTypes = new Array(tiles.length)

      for (let index = 0; index < tiles.length; index += 1) {
        const node = documentRef.createElement('div')
        const x = index % width
        const y = Math.floor(index / width)
        node.className = 'game-tile'
        node.dataset.x = String(x)
        node.dataset.y = String(y)
        node.setAttribute('role', 'gridcell')
        node.setAttribute('aria-hidden', 'true')
        mapTileNodes[index] = node
        fragment.append(node)
      }

      dom.map.replaceChildren(fragment)
      dom.map.setAttribute('role', 'grid')
      dom.map.setAttribute('aria-rowcount', String(height))
      dom.map.setAttribute('aria-colcount', String(width))
    }

    for (let index = 0; index < tiles.length; index += 1) {
      const type = tiles[index]
      if (mapTileTypes[index] === type) continue
      const node = mapTileNodes[index]
      node.className = `game-tile game-tile--${type}`
      node.dataset.tile = type
      mapTileTypes[index] = type
    }

    ;[dom.powerUps, dom.bombs, dom.explosions, dom.players].forEach(layer => {
      layer.style.setProperty('--map-width', String(width))
      layer.style.setProperty('--map-height', String(height))
    })

    playerNodes.forEach(node => setEntitySize(node, width, height))
    bombNodes.forEach(node => setEntitySize(node, width, height))
    powerUpNodes.forEach(node => setEntitySize(node, width, height))
    explosionNodes.forEach(node => setEntitySize(node, width, height))
    mapDirty = false
  }

  function patchMap(changes) {
    if (!currentMap || !Array.isArray(changes)) return

    for (const change of changes) {
      const x = Math.floor(finiteNumber(change?.x, -1))
      const y = Math.floor(finiteNumber(change?.y, -1))
      if (x < 0 || y < 0 || x >= currentMap.width || y >= currentMap.height) continue
      currentMap.tiles[y * currentMap.width + x] = tileType(change?.tile ?? change?.type)
    }

    mapDirty = true
  }

  function syncBlocks(blocks) {
    if (!currentMap || !Array.isArray(blocks)) return
    const occupied = new Set()

    blocks.forEach(block => {
      const position = readPosition(block)
      const x = Math.floor(position.x)
      const y = Math.floor(position.y)
      if (x < 0 || y < 0 || x >= currentMap.width || y >= currentMap.height) return
      occupied.add(y * currentMap.width + x)
    })

    currentMap.tiles.forEach((type, index) => {
      if (type === 'block' && !occupied.has(index)) currentMap.tiles[index] = 'floor'
    })

    occupied.forEach(index => {
      if (currentMap.tiles[index] !== 'wall') currentMap.tiles[index] = 'block'
    })
    mapDirty = true
  }

  function recordClockSample(serverTime, receivedAt) {
    if (!Number.isFinite(serverTime)) return
    clockSamples.push(receivedAt - serverTime)
    if (clockSamples.length > MAX_CLOCK_SAMPLES) clockSamples.shift()
    clockOffset = Math.min(...clockSamples)
  }

  function normalizeSnapshot(message, receivedAt = localNow()) {
    const givenTime = Number(message?.serverTime)
    const hasServerTime = Number.isFinite(givenTime)
    const serverTime = hasServerTime ? givenTime : receivedAt
    if (hasServerTime) recordClockSample(serverTime, receivedAt)

    const players = Array.isArray(message?.players) ? message.players : []
    return {
      serverTime,
      hasServerTime,
      receivedAt,
      players,
      playerById: new Map(players.map(player => [String(player.id), player])),
      bombs: Array.isArray(message?.bombs) ? message.bombs : [],
      powerUps: Array.isArray(message?.powerUps) ? message.powerUps : [],
      explosions: Array.isArray(message?.explosions) ? message.explosions : [],
      blocks: Array.isArray(message?.blocks) ? message.blocks : null,
      map: message?.map ? normalizeMap(message.map) : null
    }
  }

  function addSnapshot(message) {
    const snapshot = normalizeSnapshot(message)
    if (snapshot.hasServerTime) {
      snapshots = snapshots.filter(item => item.hasServerTime)
    } else if (snapshots.some(item => item.hasServerTime)) {
      return
    }
    const duplicateIndex = snapshots.findIndex(item => item.serverTime === snapshot.serverTime)

    if (duplicateIndex >= 0) {
      snapshots[duplicateIndex] = snapshot
    } else {
      snapshots.push(snapshot)
      snapshots.sort((left, right) => left.serverTime - right.serverTime)
    }

    if (snapshots.length > MAX_SNAPSHOTS) {
      snapshots.splice(0, snapshots.length - MAX_SNAPSHOTS)
    }
  }

  function selectSnapshots(timestamp) {
    if (!snapshots.length) return null
    const offset = clockOffset ?? 0
    const targetTime = timestamp - offset - interpolationDelay

    while (snapshots.length > 2 && snapshots[1].serverTime <= targetTime) {
      snapshots.shift()
    }

    const from = snapshots[0]
    const to = snapshots[1] || from
    if (from === to || targetTime <= from.serverTime) {
      return { from, to: from, alpha: 0, targetTime }
    }

    if (targetTime >= to.serverTime) {
      return { from: to, to, alpha: 0, targetTime }
    }

    const duration = to.serverTime - from.serverTime
    const alpha = duration > 0 ? (targetTime - from.serverTime) / duration : 0
    return { from, to, alpha: Math.max(0, Math.min(1, alpha)), targetTime }
  }

  function createPlayerNode(player) {
    const node = dom.players.ownerDocument.createElement('div')
    const shadow = dom.players.ownerDocument.createElement('span')
    const body = dom.players.ownerDocument.createElement('div')
    const face = dom.players.ownerDocument.createElement('span')
    const name = dom.players.ownerDocument.createElement('span')
    node.className = 'game-entity game-player'
    shadow.className = 'game-player__shadow'
    body.className = 'game-player__body'
    face.className = 'game-player__face'
    face.textContent = '•‿•'
    name.className = 'game-player__name'
    body.append(face)
    node.append(shadow, body, name)
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.style.willChange = 'transform'
    node.dataset.playerId = String(player.id)
    node.dataset.entityId = String(player.id)
    setEntitySize(node, currentMap?.width, currentMap?.height)
    dom.players.append(node)
    return node
  }

  function updatePlayerNode(node, player) {
    const id = String(player.id)
    const metadata = playerMetadata.get(id) || {}
    const nickname = player.nickname ?? metadata.nickname ?? 'Player'
    const alive = player.alive !== false && player.eliminated !== true
    const eliminated = player.eliminated === true
    const invulnerable = player.invulnerable === true
    const slot = positiveInteger(player.slot ?? metadata.slot, 0)
    const lives = Math.max(0, finiteNumber(player.lives ?? metadata.lives, 3))

    setText(node.querySelector('.game-player__name'), nickname)
    node.classList.toggle('game-player--local', id === localPlayerId)
    node.classList.toggle('game-player--dead', !alive)
    node.classList.toggle('game-player--eliminated', eliminated)
    node.classList.toggle('game-player--invulnerable', invulnerable)
    node.dataset.alive = String(alive)
    node.dataset.lives = String(lives)
    node.dataset.slot = String(slot)
    node.style.setProperty('--player-color', PLAYER_COLORS[slot % PLAYER_COLORS.length])
    node.setAttribute('aria-label', `${nickname}, ${lives} lives`)
  }

  function reconcilePlayers(players) {
    const seen = new Set()

    players.forEach(player => {
      if (player?.id === undefined || player?.id === null) return
      const id = String(player.id)
      seen.add(id)
      let node = playerNodes.get(id)
      if (!node) {
        node = createPlayerNode(player)
        playerNodes.set(id, node)
      }
      updatePlayerNode(node, player)
      updateHud(player)
    })

    playerNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      playerNodes.delete(id)
    })
  }

  function createBombNode(bomb, id) {
    const node = dom.bombs.ownerDocument.createElement('div')
    const fuse = dom.bombs.ownerDocument.createElement('span')
    node.className = 'game-entity game-bomb'
    fuse.className = 'game-bomb__fuse'
    node.append(fuse)
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.dataset.bombId = id
    node.dataset.entityId = id
    node.setAttribute('aria-hidden', 'true')
    setEntitySize(node, currentMap?.width, currentMap?.height)
    dom.bombs.append(node)
    return node
  }

  function reconcileBombs(bombs, targetTime) {
    const seen = new Set()

    bombs.forEach((bomb, index) => {
      const id = entityId(bomb, index, 'bomb')
      seen.add(id)
      let node = bombNodes.get(id)
      if (!node) {
        node = createBombNode(bomb, id)
        bombNodes.set(id, node)
      }

      const position = readPosition(bomb)
      setTransform(node, position.x, position.y)
      node.dataset.ownerId = String(bomb?.ownerId ?? '')
    })

    bombNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      bombNodes.delete(id)
    })
  }

  function createPowerUpNode(powerUp, id) {
    const node = dom.powerUps.ownerDocument.createElement('div')
    node.className = 'game-entity game-powerup'
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.dataset.powerUpId = id
    node.dataset.entityId = id
    setEntitySize(node, currentMap?.width, currentMap?.height)
    dom.powerUps.append(node)
    return node
  }

  function reconcilePowerUps(powerUps) {
    const seen = new Set()

    powerUps.forEach((powerUp, index) => {
      const id = entityId(powerUp, index, 'powerup')
      const type = normalizePowerUpType(powerUp?.type ?? powerUp?.kind)
      seen.add(id)
      let node = powerUpNodes.get(id)
      if (!node) {
        node = createPowerUpNode(powerUp, id)
        powerUpNodes.set(id, node)
      }

      const position = readPosition(powerUp)
      setTransform(node, position.x, position.y)
      node.className = `game-entity game-powerup game-powerup--${type}`
      node.dataset.powerUpType = type
      node.setAttribute('aria-label', powerUpLabel(type))
      node.title = powerUpLabel(type)
    })

    powerUpNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      powerUpNodes.delete(id)
    })
  }

  function flattenExplosions(explosions, targetTime) {
    const cells = []
    nextExplosionExpiry = null

    explosions.forEach((explosion, explosionIndex) => {
      const expiresAt = Number(explosion?.expiresAt)
      if (Number.isFinite(expiresAt)) {
        if (expiresAt <= targetTime) return
        if (nextExplosionExpiry === null || expiresAt < nextExplosionExpiry) {
          nextExplosionExpiry = expiresAt
        }
      }

      const nested = explosion?.tiles ?? explosion?.cells
      if (Array.isArray(nested)) {
        const parentId = entityId(explosion, explosionIndex, 'explosion')
        nested.forEach((cell, cellIndex) => {
          const position = readPosition(cell)
          cells.push({
            ...cell,
            x: position.x,
            y: position.y,
            id: `${parentId}:${cell?.id ?? `${position.x}:${position.y}:${cellIndex}`}`
          })
        })
      } else {
        cells.push(explosion)
      }
    })

    return cells
  }

  function createExplosionNode(id) {
    const node = dom.explosions.ownerDocument.createElement('div')
    node.className = 'game-entity game-explosion'
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.dataset.explosionId = id
    node.dataset.entityId = id
    node.setAttribute('aria-hidden', 'true')
    setEntitySize(node, currentMap?.width, currentMap?.height)
    dom.explosions.append(node)
    return node
  }

  function reconcileExplosions(explosions, targetTime) {
    const cells = flattenExplosions(explosions, targetTime)
    const seen = new Set()

    cells.forEach((cell, index) => {
      const id = entityId(cell, index, 'explosion-cell')
      seen.add(id)
      let node = explosionNodes.get(id)
      if (!node) {
        node = createExplosionNode(id)
        explosionNodes.set(id, node)
      }

      const position = readPosition(cell)
      const direction = String(cell?.direction ?? cell?.kind ?? 'center').toLowerCase()
      setTransform(node, position.x, position.y)
      node.dataset.direction = direction
    })

    explosionNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      explosionNodes.delete(id)
    })
  }

  function findHudRow(id) {
    if (!dom) return null
    const hudRoot = queryFrom(root, '#game-hud, [data-game-hud]') || root
    const candidates = typeof hudRoot?.querySelectorAll === 'function'
      ? hudRoot.querySelectorAll('[data-player-hud][data-player-id]')
      : []
    for (const candidate of candidates) {
      if (candidate.dataset.playerId === id) return candidate
    }
    return null
  }

  function createHudRow(id) {
    if (!dom?.hudList) return null
    const documentRef = dom.hudList.ownerDocument
    const row = documentRef.createElement('article')
    row.className = 'game-player-hud'
    row.dataset.playerHud = ''
    row.dataset.playerId = id

    const fields = [
      ['name', ''],
      ['lives', '0'],
      ['bombs', '1'],
      ['range', '1'],
      ['speed', '1'],
      ['status', '']
    ]
    fields.forEach(([field, value]) => {
      const span = documentRef.createElement('span')
      span.dataset[`hud${field[0].toUpperCase()}${field.slice(1)}`] = ''
      span.textContent = value
      row.append(span)
    })

    dom.hudList.append(row)
    generatedHudRows.add(row)
    return row
  }

  function updateHud(player) {
    if (!dom || player?.id === undefined || player?.id === null) return
    const id = String(player.id)
    let row = hudRows.get(id)
    if (!row?.isConnected) {
      row = findHudRow(id) || createHudRow(id)
      if (row) hudRows.set(id, row)
    }

    const metadata = playerMetadata.get(id) || {}
    const nickname = player.nickname ?? metadata.nickname ?? 'Player'
    const lives = Math.max(0, finiteNumber(player.lives ?? metadata.lives, 3))
    const maxBombs = Math.max(1, finiteNumber(player.maxBombs, 1))
    const range = Math.max(1, finiteNumber(player.bombRange, 1))
    const status = player.eliminated
      ? 'Eliminated'
      : player.alive === false
        ? 'Respawning'
        : 'Alive'

    if (row) {
      row.classList.toggle('game-player-hud--local', id === localPlayerId)
      row.classList.toggle('game-player-hud--eliminated', player.eliminated === true)
      setText(row.querySelector('[data-hud-name]'), nickname)
      setText(row.querySelector('[data-hud-lives]'), lives)
      setText(row.querySelector('[data-hud-bombs]'), maxBombs)
      setText(row.querySelector('[data-hud-range]'), range)
      setText(row.querySelector('[data-hud-speed]'), formatSpeed(player.speed))
      setText(row.querySelector('[data-hud-status]'), status)
    }

    if (id === localPlayerId) updateLocalHud(player, status)
  }

  function updateLocalHud(player, status) {
    setText(queryFrom(root, '#hud-lives, [data-local-lives]'), Math.max(0, finiteNumber(player.lives, 0)))
    setText(queryFrom(root, '#hud-bombs, [data-local-bombs]'), Math.max(1, finiteNumber(player.maxBombs, 1)))
    setText(queryFrom(root, '#hud-range, [data-local-range]'), Math.max(1, finiteNumber(player.bombRange, 1)))
    setText(queryFrom(root, '#hud-speed, [data-local-speed]'), formatSpeed(player.speed))
    setText(queryFrom(root, '#hud-player-status, [data-local-status]'), status)
  }

  function reconcileSnapshot(snapshot, targetTime) {
    if (snapshot.map) {
      currentMap = snapshot.map
      mapDirty = true
    }
    if (snapshot.blocks) syncBlocks(snapshot.blocks)
    if (mapDirty) applyMap()
    reconcilePlayers(snapshot.players)
    reconcileBombs(snapshot.bombs, targetTime)
    reconcilePowerUps(snapshot.powerUps)
    reconcileExplosions(snapshot.explosions, targetTime)
  }

  function updatePlayerPositions(selection) {
    const { from, to, alpha } = selection
    from.players.forEach(player => {
      if (player?.id === undefined || player?.id === null) return
      const id = String(player.id)
      const node = playerNodes.get(id)
      if (!node) return

      const start = readPosition(player)
      const destinationPlayer = to.playerById.get(id)
      const end = destinationPlayer ? readPosition(destinationPlayer) : start
      const stateChanged = destinationPlayer && (
        player.alive !== destinationPlayer.alive ||
        player.respawning !== destinationPlayer.respawning ||
        player.eliminated !== destinationPlayer.eliminated
      )
      const teleported = Math.hypot(end.x - start.x, end.y - start.y) > 1.5
      const x = stateChanged || teleported ? start.x : start.x + (end.x - start.x) * alpha
      const y = stateChanged || teleported ? start.y : start.y + (end.y - start.y) * alpha
      setTransform(node, x, y)
    })
  }

  function render(timestamp) {
    if (!bindDom()) return
    if (mapDirty) applyMap()

    const selection = selectSnapshots(timestamp)
    if (!selection) return

    const expiryReached = nextExplosionExpiry !== null && selection.targetTime >= nextExplosionExpiry
    if (selection.from !== lastDiscreteSnapshot || expiryReached) {
      reconcileSnapshot(selection.from, selection.targetTime)
      lastDiscreteSnapshot = selection.from
    }

    updatePlayerPositions(selection)
  }

  function updateFps(timestamp) {
    if (!fpsWindowStarted) fpsWindowStarted = timestamp
    fpsFrameCount += 1
    const elapsed = timestamp - fpsWindowStarted
    if (elapsed < 500) return

    const measured = fpsFrameCount * 1000 / elapsed
    fps = fps ? fps * 0.65 + measured * 0.35 : measured
    fpsFrameCount = 0
    fpsWindowStarted = timestamp

    if (dom?.fps) {
      const rounded = Math.round(fps)
      if (rounded !== lastDisplayedFps) {
        dom.fps.textContent = `${rounded} FPS`
        dom.fps.dataset.fps = String(rounded)
        lastDisplayedFps = rounded
      }
    }
  }

  function frame(timestamp) {
    if (!running) return
    frameHandle = null
    updateFps(timestamp)
    render(timestamp)
    requestNextFrame()
  }

  function calculateInputMask() {
    let mask = 0
    pressedCodes.forEach(code => {
      mask |= KEY_BITS[code] || 0
    })
    return mask
  }

  function emitInput(mask, force = false) {
    const previousMovementMask = currentInputMask & 0x0f
    const nextMovementMask = mask & 0x0f
    currentInputMask = mask
    if (previousMovementMask === 0 && nextMovementMask !== 0) {
      movementInputStartedAt = localNow()
    } else if (previousMovementMask !== 0 && nextMovementMask === 0) {
      movementInputStartedAt = null
    }
    if (!force && mask === lastAttemptedInputMask) return
    lastAttemptedInputMask = mask
    inputSequence += 1

    try {
      options.send({ type: 'input', seq: inputSequence, keys: mask })
    } catch {
      // Network status is owned by the caller. Input events must never break
      // the animation loop when a socket closes between two frames.
    }
  }

  function handleKeyDown(event) {
    const bit = KEY_BITS[event.code]
    if (!bit || !gameInitialized || gameEnded || isTypingTarget(event.target)) return
    if (event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    if (inputReleaseTimer !== null && bit !== INPUT_BITS.BOMB) {
      clearTimeout(inputReleaseTimer)
      inputReleaseTimer = null
    }
    pressedCodes.add(event.code)
    const nextMask = calculateInputMask()
    const latchedMovement = inputReleaseTimer === null ? 0 : currentInputMask & 0x0f
    emitInput(nextMask | latchedMovement)
  }

  function handleKeyUp(event) {
    const bit = KEY_BITS[event.code]
    if (!bit) return
    if (pressedCodes.has(event.code)) event.preventDefault()
    pressedCodes.delete(event.code)
    const nextMask = calculateInputMask()
    const movementReleased = bit !== INPUT_BITS.BOMB && (nextMask & 0x0f) === 0
    const heldForMs = movementInputStartedAt === null
      ? MIN_MOVEMENT_TAP_MS
      : localNow() - movementInputStartedAt
    const remainingTapMs = Math.max(0, MIN_MOVEMENT_TAP_MS - heldForMs)
    if (movementReleased && remainingTapMs > 0) {
      if (inputReleaseTimer !== null) clearTimeout(inputReleaseTimer)
      inputReleaseTimer = setTimeout(() => {
        inputReleaseTimer = null
        emitInput(calculateInputMask())
      }, remainingTapMs)
    } else {
      const latchedMovement = inputReleaseTimer === null ? 0 : currentInputMask & 0x0f
      emitInput(nextMask | latchedMovement)
    }
  }

  function releaseInput(sendToServer = true) {
    if (inputReleaseTimer !== null) {
      clearTimeout(inputReleaseTimer)
      inputReleaseTimer = null
    }
    const hadInput = pressedCodes.size > 0 || currentInputMask !== 0
    pressedCodes.clear()
    if (!hadInput) return
    if (sendToServer) emitInput(0)
    else {
      currentInputMask = 0
      lastAttemptedInputMask = 0
      movementInputStartedAt = null
    }
  }

  function handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.hidden) releaseInput()
  }

  function attachInput() {
    if (inputAttached || typeof window === 'undefined') return
    window.addEventListener('keydown', handleKeyDown, { passive: false })
    window.addEventListener('keyup', handleKeyUp, { passive: false })
    window.addEventListener('blur', releaseInput)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    inputAttached = true
  }

  function detachInput() {
    if (!inputAttached || typeof window === 'undefined') return
    window.removeEventListener('keydown', handleKeyDown)
    window.removeEventListener('keyup', handleKeyUp)
    window.removeEventListener('blur', releaseInput)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
    inputAttached = false
  }

  function setStatus(text) {
    if (bindDom()) setText(dom.status, text)
  }

  function showGameOver(message) {
    if (!bindDom()) return
    const winner = message?.winner
    const winnerId = String(message?.winnerId ?? winner?.id ?? '')
    const winnerName = winner?.nickname ?? message?.winnerNickname ?? 'The winner'
    const localWon = localPlayerId !== null && winnerId === localPlayerId
    const title = message?.title ?? (localWon ? 'You won!' : `${winnerName} wins`)
    const detail = message?.message ?? (localWon
      ? 'You are the last bomber standing.'
      : 'The match is over.')

    setText(dom.status, title)
    if (!dom.gameOver) return
    dom.gameOver.hidden = false
    dom.gameOver.classList.add('game-over--visible')
    setText(dom.gameOver.querySelector('[data-game-over-title]'), title)
    setText(dom.gameOver.querySelector('[data-game-over-message]'), detail)
  }

  function resetForGame(message) {
    gameInitialized = true
    gameEnded = false
    snapshots = []
    lastDiscreteSnapshot = null
    nextExplosionExpiry = null
    clockSamples = []
    clockOffset = null
    if (inputReleaseTimer !== null) {
      clearTimeout(inputReleaseTimer)
      inputReleaseTimer = null
    }
    pressedCodes.clear()
    currentInputMask = 0
    lastAttemptedInputMask = 0
    movementInputStartedAt = null
    inputSequence = 0
    playerMetadata.clear()

    const id = message?.localPlayerId ?? message?.playerId
    if (id !== undefined && id !== null) localPlayerId = String(id)

    const players = Array.isArray(message?.players) ? message.players : []
    players.forEach(player => {
      if (player?.id !== undefined && player?.id !== null) {
        playerMetadata.set(String(player.id), { ...player })
      }
    })

    const map = normalizeMap(message?.map)
    if (map) {
      currentMap = map
      mapDirty = true
    }

    addSnapshot({
      serverTime: message?.serverTime,
      players,
      bombs: message?.bombs,
      powerUps: message?.powerUps,
      explosions: message?.explosions,
      blocks: message?.blocks
    })

    if (bindDom()) {
      if (dom.gameOver) {
        dom.gameOver.hidden = true
        dom.gameOver.classList.remove('game-over--visible')
      }
      setText(dom.status, 'Match in progress')
      applyMap()
    }

    start()
  }

  function finishGame(message) {
    gameEnded = true
    releaseInput(false)
    if (message?.state && typeof message.state === 'object') {
      const finalSnapshot = normalizeSnapshot(message.state)
      snapshots = [finalSnapshot]
      lastDiscreteSnapshot = null
    }
    if (bindDom()) render(localNow())
    showGameOver(message)
    detachInput()
    cancelFrame()
    running = false
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object') return false

    if (message.type === 'game_init') {
      resetForGame(message)
      return true
    }

    if (message.type === 'game_state') {
      addSnapshot(message)
      return true
    }

    if (message.type === 'map_update') {
      if (message.map) {
        const map = normalizeMap(message.map)
        if (map) currentMap = map
      } else {
        patchMap(message.changes)
      }
      mapDirty = true
      return true
    }

    if (message.type === 'block_destroyed') {
      return true
    }

    if (message.type === 'game_event') {
      return true
    }

    if (message.type === 'game_over') {
      finishGame(message)
      return true
    }

    return false
  }

  function start() {
    if (running) {
      attachInput()
      return true
    }
    if (typeof requestAnimationFrame !== 'function') return false
    running = true
    attachInput()
    fpsWindowStarted = 0
    fpsFrameCount = 0
    requestNextFrame()
    return true
  }

  function stop() {
    releaseInput()
    detachInput()
    cancelFrame()
    running = false
  }

  function destroy() {
    stop()
    clearNodeCache(playerNodes)
    clearNodeCache(bombNodes)
    clearNodeCache(powerUpNodes)
    clearNodeCache(explosionNodes)
    generatedHudRows.forEach(row => row.remove())
    generatedHudRows.clear()
    hudRows.clear()
    mapTileNodes.forEach(node => node.remove())
    mapTileNodes = []
    mapTileTypes = []
    snapshots = []
    playerMetadata.clear()
    dom = null
    currentMap = null
    mapDirty = false
    gameInitialized = false
    gameEnded = false
  }

  function setLocalPlayerId(id) {
    localPlayerId = id === undefined || id === null ? null : String(id)
    lastDiscreteSnapshot = null
  }

  function syncInput() {
    emitInput(currentInputMask, true)
  }

  function getFps() {
    return fps
  }

  function getStats() {
    return {
      running,
      initialized: gameInitialized,
      ended: gameEnded,
      fps,
      snapshots: snapshots.length,
      players: playerNodes.size,
      bombs: bombNodes.size,
      powerUps: powerUpNodes.size,
      explosions: explosionNodes.size,
      inputMask: currentInputMask
    }
  }

  if (autoStart) start()

  return {
    handleMessage,
    start,
    stop,
    destroy,
    setLocalPlayerId,
    syncInput,
    getFps,
    getStats
  }
}

export { INPUT_BITS, createGameRuntime }
