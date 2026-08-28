/**
 * DOM renderer for the Bomberman arena.
 *
 * Owns the arena DOM (map tiles, players, bombs, power-ups, explosions, HUD)
 * and the server-snapshot interpolation buffer. game-runtime.js drives this
 * with server messages and per-frame timestamps; this module never touches
 * input or the network.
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

import {
  LAYER_SELECTORS,
  MAX_SNAPSHOTS,
  MAX_CLOCK_SAMPLES,
  DEFAULT_INTERPOLATION_DELAY,
  PLAYER_COLORS,
  finiteNumber,
  positiveInteger,
  localNow,
  entityId,
  readPosition,
  setText,
  setTransform,
  setEntitySize,
  normalizePowerUpType,
  powerUpLabel,
  tileType,
  normalizeMap,
  queryFrom,
  formatSpeed
} from './game-runtime-utils.js'

function createGameRenderer(options = {}) {
  const root = options.root ?? (typeof document !== 'undefined' ? document : null)
  const interpolationDelay = Math.max(0, finiteNumber(
    options.interpolationDelay,
    DEFAULT_INTERPOLATION_DELAY
  ))
  const getLocalPlayerId = typeof options.getLocalPlayerId === 'function'
    ? options.getLocalPlayerId
    : () => null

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

  function updateMap(message) {
    if (message?.map) {
      const map = normalizeMap(message.map)
      if (map) currentMap = map
    } else {
      patchMap(message?.changes)
    }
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
    node.classList.toggle('game-player--local', id === getLocalPlayerId())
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
      row.classList.toggle('game-player-hud--local', id === getLocalPlayerId())
      row.classList.toggle('game-player-hud--eliminated', player.eliminated === true)
      setText(row.querySelector('[data-hud-name]'), nickname)
      setText(row.querySelector('[data-hud-lives]'), lives)
      setText(row.querySelector('[data-hud-bombs]'), maxBombs)
      setText(row.querySelector('[data-hud-range]'), range)
      setText(row.querySelector('[data-hud-speed]'), formatSpeed(player.speed))
      setText(row.querySelector('[data-hud-status]'), status)
    }

    if (id === getLocalPlayerId()) updateLocalHud(player, status)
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

  function tick(timestamp) {
    updateFps(timestamp)
    render(timestamp)
  }

  function setStatus(text) {
    if (bindDom()) setText(dom.status, text)
  }

  function showGameOver(message) {
    if (!bindDom()) return
    const winner = message?.winner
    const winnerId = String(message?.winnerId ?? winner?.id ?? '')
    const winnerName = winner?.nickname ?? message?.winnerNickname ?? 'The winner'
    const localWon = getLocalPlayerId() !== null && winnerId === getLocalPlayerId()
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

  function startMatch(message) {
    snapshots = []
    lastDiscreteSnapshot = null
    nextExplosionExpiry = null
    clockSamples = []
    clockOffset = null
    playerMetadata.clear()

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
  }

  function setFinalSnapshot(state) {
    if (state && typeof state === 'object') {
      const finalSnapshot = normalizeSnapshot(state)
      snapshots = [finalSnapshot]
      lastDiscreteSnapshot = null
    }
    render(localNow())
  }

  function forceReconcile() {
    lastDiscreteSnapshot = null
  }

  function getFps() {
    return fps
  }

  function resetFps() {
    fpsWindowStarted = 0
    fpsFrameCount = 0
  }

  function getEntityCounts() {
    return {
      snapshots: snapshots.length,
      players: playerNodes.size,
      bombs: bombNodes.size,
      powerUps: powerUpNodes.size,
      explosions: explosionNodes.size
    }
  }

  function destroy() {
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
  }

  return {
    render,
    tick,
    addSnapshot,
    updateMap,
    startMatch,
    setFinalSnapshot,
    setStatus,
    showGameOver,
    forceReconcile,
    getFps,
    resetFps,
    getEntityCounts,
    destroy
  }
}

export { createGameRenderer }
