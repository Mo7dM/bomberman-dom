# Bomberman DOM

A dependency-free multiplayer Bomberman-style game: a Go backend (WebSocket
protocol, lobby, and authoritative game engine, all hand-rolled with no
external packages) and a frontend built with the custom `mini-framework` and
native DOM elements. It does not use Canvas, WebGL, React, Vue, or another
frontend framework.

## Run

Go 1.21 or newer is required. There are no Go module dependencies and no
npm dependencies to install.

```bash
cd backend && go run .
```

Open [http://localhost:8080](http://localhost:8080) in 2–4 browsers or private windows.

```bash
cd backend && go test ./...   # backend unit tests, when present
npm run check                 # syntax-checks every frontend file
```

## Controls

| Action | Keys |
|---|---|
| Move | Arrow keys or `WASD` |
| Place bomb | `Space` |
| Chat | Use the chat field in the lobby or match sidebar |

## Implemented mandatory features

- Nickname entry and validation
- Waiting page with a synchronized `1 / 4` player counter
- Real-time lobby and in-game chat
- 2–4 player matches
- 20-second preparation period after two players join
- Immediate 10-second countdown when the fourth player joins
- 10-second final countdown before all clients start together
- Fixed 15×13 map visible in full
- Permanent walls and randomized destructible blocks
- Safe corner spawn routes that let every player escape an initial bomb
- Server-authoritative continuous movement and collision
- Bomb capacity, 2.5-second fuses, and chain reactions
- Four-direction flames that stop at walls and destroyed blocks
- Three lives, respawning, temporary invulnerability, and elimination
- Bomb, flame, and speed power-ups
- Guaranteed demonstration of all three mandatory power-up types, followed by random drops
- Last-player-standing victory and simultaneous-elimination draws
- Disconnect elimination and winner evaluation

## Architecture

```text
Browser clients
  mini-framework VDOM/store/router for screens and stable game shell
  one requestAnimationFrame renderer for gameplay entities
  WebSocket input/chat messages
            │
            ▼
Go server
  HTTP static-file allowlist (serves frontend/ only; backend/ is never exposed)
  WebSocket handshake/framing/heartbeat/backpressure protection
  authoritative lobby and countdown
  60Hz fixed-step game simulation
  20Hz state snapshots
```

Clients send key-state changes, never positions. The server calculates movement, collision, bombs, damage, blocks, power-ups, lives, and victory. This keeps every browser synchronized and prevents clients from declaring impossible game state.

## Performance design

- The server simulates at 60Hz but broadcasts at most 20 snapshots per second.
- Missed snapshots are coalesced instead of sent in a burst after an event-loop stall.
- The client keeps snapshots outside the general UI store.
- A single `requestAnimationFrame` loop interpolates player positions.
- Player movement updates only `transform: translate3d(...)`.
- Walls and floor tiles are created once; entity nodes are cached and reconciled only when sets change.
- Only moving players use `will-change: transform`.
- The full virtual DOM is not diffed for every server snapshot.
- An on-screen FPS meter measures the active animation loop.

Use Chrome or Firefox DevTools Performance/Rendering panels for the final machine-specific paint, layer, and frame-time audit.

## WebSocket protocol

Client messages:

```text
join          nickname request
chat          lobby/match message
input         sequenced movement/bomb bitmask
```

Server messages:

```text
joined        accepted player identity
lobby_state   players, phase, and timer
chat          player/system message
game_start    synchronized route transition
game_init     map, rules, and initial players
game_state    authoritative gameplay snapshot
game_event    block/bomb/player/power-up event
game_over     winner/draw and complete final state
error         validation/protocol error
```

The custom transport supports text frames, close, Ping/Pong heartbeat, partial TCP reads, bounded payloads, same-origin validation, connection/rate limits, and slow-client backpressure protection.

## Source layout

```text
frontend/                Served as static files under /frontend/; backend/ never is
  main.js                 Entry point: store, router, socket message coordination
  index.html              Page shell
  styles.css              Lobby and responsive game presentation
  screens/
    websocket.js          Browser WebSocket wrapper (connect/send/close, reconnect state)
    nickname.js           Nickname entry screen
    waiting.js             Lobby waiting-room screen: status card + chat panel
    game.js                 Arena shell, HUD, match chat, result screen
  game/                    requestAnimationFrame runtime, split by entity
    index.js                Composition root: input handling, message routing,
                             snapshot interpolation, render loop, rAF lifecycle
    map.js                  Tile grid creation/patching
    player.js               Player nodes + HUD rows
    bomb.js, powerup.js, explosion.js
    utils.js                Shared stateless constants and helpers
                             (no collision.js: collision is server-authoritative)
  framework/               The supplied custom mini-framework (VDOM, store, router, events)

backend/                  Go module; never served over HTTP
  main.go                  HTTP server, static-file allowlist, WebSocket upgrade route
  lobby/
    lobby.go               Nicknames, player count, timers, game handoff
    chat.go                 Chat sanitization and per-lobby chat history
  game/
    room.go                 Authoritative fixed-timestep gameplay engine
    map.go                  Map generation/validation
    rules.go                 Default simulation rules
  websocket/
    connection.go            Handshake, read/write loops, heartbeat, backpressure
    frame.go                  RFC 6455 frame encode/decode
```

## Test coverage

The backend's Go packages (`websocket`, `game`, `lobby`) previously had unit tests covering the WebSocket handshake and frame codec, map generation and safe spawn escape routes, movement/collision, bomb capacity and fuses, chain reactions, block destruction, all three power-ups, elimination/respawn/draw logic, disconnect victory, snapshot rate capping, lobby timing, nickname/chat rules, and the full lobby-to-game handoff — all passing under `go test -race`. Those test files were deleted; the game logic itself is unchanged and still runs, but there's currently no automated verification.

The optional bonus modes and bonus power-ups are not included; the complete mandatory project is implemented.
