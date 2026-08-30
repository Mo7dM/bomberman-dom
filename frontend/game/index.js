/**
 * Game module entry point.
 *
 * Wires keyboard input and server messages into one requestAnimationFrame
 * loop, composing the per-entity DOM layers in this folder (map/player/bomb/
 * explosion/powerup). The virtual DOM owns the page shell; this module only
 * owns the arena contents.
 *
 * There is no collision.js here: collision is entirely server-authoritative
 * (see backend/game/room.go) — the client only renders snapshots it's sent.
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
  INPUT_BITS,
  KEY_BITS,
  MIN_MOVEMENT_TAP_MS,
  LAYER_SELECTORS,
  MAX_SNAPSHOTS,
  MAX_CLOCK_SAMPLES,
  DEFAULT_INTERPOLATION_DELAY,
  finiteNumber,
  readPosition,
  localNow,
  isTypingTarget,
  setText,
  normalizeMap,
  queryFrom
} from './utils.js'
import { createMapLayer } from './map.js'
import { createPlayerLayer } from './player.js'
import { createBombLayer } from './bomb.js'
import { createPowerUpLayer } from './powerup.js'
import { createExplosionLayer } from './explosion.js'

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
  let inputSequence = 0
  let currentInputMask = 0
  let lastAttemptedInputMask = 0
  let pressedCodes = new Set()
  let movementInputStartedAt = null
  let inputReleaseTimer = null

  let dom = null
  let snapshots = []
  let lastDiscreteSnapshot = null
  let clockSamples = []
  let clockOffset = null
  let fps = 0
  let fpsWindowStarted = 0
  let fpsFrameCount = 0
  let lastDisplayedFps = null

  const getLocalPlayerId = () => localPlayerId
  const mapLayer = createMapLayer()
  const playerLayer = createPlayerLayer({ root, getLocalPlayerId })
  const bombLayer = createBombLayer()
  const powerUpLayer = createPowerUpLayer()
  const explosionLayer = createExplosionLayer()

  function clearDomReferences() {
    playerLayer.clearCache()
    bombLayer.clearCache()
    powerUpLayer.clearCache()
    explosionLayer.clearCache()
    mapLayer.clearNodesOnRebind()
    lastDiscreteSnapshot = null
    dom = null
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

    mapLayer.markDirtyIfMapExists()
    return true
  }

  function applyMapAndResize() {
    mapLayer.apply(dom)
    const { width, height } = mapLayer.getSize()
    playerLayer.resizeAll(width, height)
    bombLayer.resizeAll(width, height)
    powerUpLayer.resizeAll(width, height)
    explosionLayer.resizeAll(width, height)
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

  function reconcileSnapshot(snapshot, targetTime) {
    if (snapshot.map) mapLayer.setInitial(snapshot.map)
    if (snapshot.blocks) mapLayer.syncBlocks(snapshot.blocks)
    if (mapLayer.isDirty()) applyMapAndResize()

    const mapSize = mapLayer.getSize()
    playerLayer.reconcile(dom, snapshot.players, mapSize)
    bombLayer.reconcile(dom, snapshot.bombs, mapSize)
    powerUpLayer.reconcile(dom, snapshot.powerUps, mapSize)
    explosionLayer.reconcile(dom, snapshot.explosions, targetTime, mapSize)
  }

  function updatePlayerPositions(selection) {
    const { from, to, alpha } = selection
    from.players.forEach(player => {
      if (player?.id === undefined || player?.id === null) return
      const id = String(player.id)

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
      playerLayer.updatePosition(id, x, y)
    })
  }

  function render(timestamp) {
    if (!bindDom()) return
    if (mapLayer.isDirty()) applyMapAndResize()

    const selection = selectSnapshots(timestamp)
    if (!selection) return

    const nextExpiry = explosionLayer.getNextExpiry()
    const expiryReached = nextExpiry !== null && selection.targetTime >= nextExpiry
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

  function startMatch(message) {
    snapshots = []
    lastDiscreteSnapshot = null
    clockSamples = []
    clockOffset = null
    explosionLayer.resetExpiry()

    const players = Array.isArray(message?.players) ? message.players : []
    playerLayer.setMetadata(players)

    const map = normalizeMap(message?.map)
    if (map) mapLayer.setInitial(map)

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
      applyMapAndResize()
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

  function frame(timestamp) {
    if (!running) return
    frameHandle = null
    tick(timestamp)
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

  function resetForGame(message) {
    gameInitialized = true
    gameEnded = false
    if (inputReleaseTimer !== null) {
      clearTimeout(inputReleaseTimer)
      inputReleaseTimer = null
    }
    pressedCodes.clear()
    currentInputMask = 0
    lastAttemptedInputMask = 0
    movementInputStartedAt = null
    inputSequence = 0

    const id = message?.localPlayerId ?? message?.playerId
    if (id !== undefined && id !== null) localPlayerId = String(id)

    startMatch(message)

    start()
  }

  function finishGame(message) {
    gameEnded = true
    releaseInput(false)
    setFinalSnapshot(message?.state)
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
      mapLayer.replaceOrPatch(message)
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
    playerLayer.destroy()
    bombLayer.destroy()
    powerUpLayer.destroy()
    explosionLayer.destroy()
    mapLayer.destroy()
    snapshots = []
    dom = null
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
      inputMask: currentInputMask,
      snapshots: snapshots.length,
      players: playerLayer.getCount(),
      bombs: bombLayer.getCount(),
      powerUps: powerUpLayer.getCount(),
      explosions: explosionLayer.getCount(),
      fps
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
