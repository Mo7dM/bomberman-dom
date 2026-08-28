import path from 'node:path'
import { fileURLToPath } from 'node:url'

// --- Server bootstrap paths ---

const currentDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(currentDirectory, '..', '..')
const clientRoot = path.join(projectRoot, 'game', 'client')
const frameworkRoot = path.join(projectRoot, 'framework')
const port = Number.parseInt(process.env.PORT || '8080', 10)

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
}

// --- Lobby configuration ---

const MAX_PLAYERS = 4
const MIN_PLAYERS = 2
const WAIT_DURATION_MS = 20_000
const COUNTDOWN_DURATION_MS = 10_000
const MAX_CONNECTIONS = 32
const JOIN_TIMEOUT_MS = 15_000
const MAX_MESSAGES_PER_SECOND = 120

// --- Game rules and enums ---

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

// --- WebSocket transport (RFC 6455) ---

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD_BYTES = 16 * 1024
const MAX_BUFFERED_BYTES = 64 * 1024
const MAX_PENDING_WRITE_BYTES = 256 * 1024
const HEARTBEAT_INTERVAL_MS = 15_000
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

export {
  currentDirectory,
  projectRoot,
  clientRoot,
  frameworkRoot,
  port,
  contentTypes,
  MAX_PLAYERS,
  MIN_PLAYERS,
  WAIT_DURATION_MS,
  COUNTDOWN_DURATION_MS,
  MAX_CONNECTIONS,
  JOIN_TIMEOUT_MS,
  MAX_MESSAGES_PER_SECOND,
  MAP_WIDTH,
  MAP_HEIGHT,
  MAX_GAME_PLAYERS,
  MIN_GAME_PLAYERS,
  TILE,
  POWER_UP,
  INPUT,
  INPUT_MASK,
  SPAWN_POSITIONS,
  SAFE_SPAWN_TILES,
  DEFAULT_RULES,
  DIRECTIONS,
  WEBSOCKET_GUID,
  MAX_PAYLOAD_BYTES,
  MAX_BUFFERED_BYTES,
  MAX_PENDING_WRITE_BYTES,
  HEARTBEAT_INTERVAL_MS,
  utf8Decoder
}
