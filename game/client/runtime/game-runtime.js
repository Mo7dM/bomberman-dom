/**
 * Game runtime entry point.
 *
 * Wires keyboard input and server messages to the DOM renderer
 * (game/runtime/game-renderer.js) inside one requestAnimationFrame loop. The
 * virtual DOM owns the page shell; this runtime only owns the arena
 * contents, driven through game/runtime/game-renderer.js.
 */

import { INPUT_BITS, KEY_BITS, MIN_MOVEMENT_TAP_MS, localNow, isTypingTarget } from './game-runtime-utils.js'
import { createGameRenderer } from './game-renderer.js'

function createGameRuntime(options = {}) {
  if (typeof options.send !== 'function') {
    throw new TypeError('createGameRuntime requires a send(message) callback')
  }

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

  const renderer = createGameRenderer({
    root: options.root,
    interpolationDelay: options.interpolationDelay,
    getLocalPlayerId: () => localPlayerId
  })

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
    renderer.tick(timestamp)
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

    renderer.startMatch(message)

    start()
  }

  function finishGame(message) {
    gameEnded = true
    releaseInput(false)
    renderer.setFinalSnapshot(message?.state)
    renderer.showGameOver(message)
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
      renderer.addSnapshot(message)
      return true
    }

    if (message.type === 'map_update') {
      renderer.updateMap(message)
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
    renderer.resetFps()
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
    renderer.destroy()
    gameInitialized = false
    gameEnded = false
  }

  function setLocalPlayerId(id) {
    localPlayerId = id === undefined || id === null ? null : String(id)
    renderer.forceReconcile()
  }

  function syncInput() {
    emitInput(currentInputMask, true)
  }

  function getFps() {
    return renderer.getFps()
  }

  function getStats() {
    return {
      running,
      initialized: gameInitialized,
      ended: gameEnded,
      inputMask: currentInputMask,
      ...renderer.getEntityCounts(),
      fps: renderer.getFps()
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
