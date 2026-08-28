/**
 * Stateless constants and helper functions shared by the game runtime
 * (game/runtime/game-runtime.js) and its DOM renderer (game/runtime/game-renderer.js).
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

export {
  INPUT_BITS,
  KEY_BITS,
  LAYER_SELECTORS,
  MAX_SNAPSHOTS,
  MAX_CLOCK_SAMPLES,
  DEFAULT_INTERPOLATION_DELAY,
  MAX_MAP_SIDE,
  PLAYER_COLORS,
  MIN_MOVEMENT_TAP_MS,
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
  flattenTiles,
  normalizeMap,
  queryFrom,
  isTypingTarget,
  formatSpeed
}
