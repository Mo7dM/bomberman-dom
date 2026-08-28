# Bomberman DOM

A dependency-free multiplayer Bomberman-style game built with the custom `mini-framework`, native DOM elements, Node.js, and WebSockets. It does not use Canvas, WebGL, React, Vue, or another frontend framework.

## Run

Node.js 20 or newer is required.

```bash
npm start
```

Open [http://localhost:8080](http://localhost:8080) in 2–4 browsers or private windows.

```bash
npm test       # game and lobby tests
npm run check  # syntax checks plus all tests
```

There are no npm dependencies to install.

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
Node.js server
  HTTP static-file allowlist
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
game/
  client/                    Browser-only; served as static files under /game/
    app.js                   Entry point: store, router, socket message coordination
    index.html               Page shell
    styles.css               Lobby and responsive game presentation
    chat.js                  Lobby chat panel and in-match chat UI components
    websocket.js             Browser WebSocket wrapper (connect/send/close, reconnect state)
    components/
      components.js          Nickname and lobby mini-framework components (root App)
      game-components.js     Arena shell, HUD, result screen
    runtime/
      game-runtime.js        Input handling, message routing, rAF loop lifecycle
      game-renderer.js       Map/entity/HUD DOM reconciliation, snapshot interpolation
      game-runtime-utils.js  Shared stateless constants and helpers
  server/                    Node-only; never served over HTTP
    index.js                 HTTP server and WebSocket upgrade route
    lobby.js                 Nicknames, player count, timers, game handoff
    game.js                  Authoritative map and gameplay engine
    websocket.js             Dependency-free WebSocket transport
    chat.js                  Chat sanitization and per-lobby chat history
    state.js                 All server-side constants: bootstrap paths, lobby
                              limits, game rules/enums, WebSocket protocol values

framework/             The supplied custom mini-framework (VDOM, store, router, events)
test/                  Deterministic lobby and game-engine tests
```

## Test coverage

The automated suite covers map structure, safe spawn escape routes, movement, wall/block collision, stale inputs, bomb capacity, fuses, active-flame and normal chain reactions, block destruction, all power-ups, three-life elimination, respawn/invulnerability, winner/draw logic, disconnect victory, snapshot capping, lobby timing, nickname rules, full-lobby rejection, chat, and lobby-to-game integration.

The optional bonus modes and bonus power-ups are not included; the complete mandatory project is implemented.
