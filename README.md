# Bomberman DOM

A multiplayer Bomberman-style game built with the custom `mini-framework` and browser DOM elements. Canvas, WebGL, and external frontend frameworks are not used.

## Current milestone

The multiplayer entry flow is implemented:

- nickname validation and unique nicknames;
- WebSocket lobby for 2–4 players;
- real-time player counter and join/leave updates;
- real-time lobby chat;
- 20-second waiting period once two players join;
- immediate 10-second countdown when four players join;
- 10-second countdown after the waiting period;
- game-start event and placeholder screen.

The map and gameplay engine are the next milestone.

## Run

Node.js 20 or newer is required. There are no npm dependencies.

```bash
npm start
```

Open [http://localhost:8080](http://localhost:8080). Use another browser or a private window to test multiple players.

For automatic checks:

```bash
npm run check
```

## Why the WebSocket server has no package

Browsers provide the WebSocket client API, but Node.js does not provide a stable built-in WebSocket server API across the supported versions. The small server transport in `server/websocket.js` implements the required HTTP upgrade and text-frame handling directly. This keeps the project dependency-free and makes the custom mini-framework the only frontend framework.

## Source layout

```text
client/           Mini-framework views, state, routing, networking, and styles
mini-framework/   The custom framework supplied for the project
server/           HTTP server, WebSocket transport, and authoritative lobby
test/             Node tests for lobby rules and message validation
```
