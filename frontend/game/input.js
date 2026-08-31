/**
 * Input handling module for the game runtime.
 * Manages keyboard state, key mapping, input masking, sequence tracking, and tap timing.
 */
import {
  INPUT_BITS,
  KEY_BITS,
  MIN_MOVEMENT_TAP_MS,
  localNow,
  isTypingTarget
} from './utils.js'

export function createInputManager(options = {}) {
  let inputSequence = 0
  let currentInputMask = 0
  let lastAttemptedInputMask = 0
  const pressedCodes = new Set()
  let movementInputStartedAt = null
  let inputReleaseTimer = null
  let inputAttached = false

  const sendInput = options.sendInput || (() => {})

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
      sendInput({ type: 'input', seq: inputSequence, keys: mask })
    } catch {
      // Network status is owned by the caller. Input events must never break
      // the animation loop when a socket closes between two frames.
    }
  }

  function handleKeyDown(event) {
    const bit = KEY_BITS[event.code]
    if (!bit || !options.isInitialized() || options.isEnded() || isTypingTarget(event.target)) return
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

  function reset() {
    if (inputReleaseTimer !== null) {
      clearTimeout(inputReleaseTimer)
      inputReleaseTimer = null
    }
    pressedCodes.clear()
    currentInputMask = 0
    lastAttemptedInputMask = 0
    movementInputStartedAt = null
    inputSequence = 0
  }

  function syncInput() {
    emitInput(currentInputMask, true)
  }

  function getMask() {
    return currentInputMask
  }

  return {
    attach: attachInput,
    detach: detachInput,
    release: releaseInput,
    reset,
    syncInput,
    getMask
  }
}
