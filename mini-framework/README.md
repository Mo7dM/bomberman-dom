# Mini Framework

A vanilla JavaScript framework built from scratch. No React, Angular, Vue, or any other library — just plain ES6+ JavaScript.

## Features

- **Virtual DOM** — Represent the DOM as plain JS objects and efficiently sync only what changed
- **State Management** — Framework-managed store with `getState`, `setState`, and `subscribe`
- **Hash Router** — Client-side routing that works without a server
- **EventBus** — Custom pub/sub event system independent of native DOM events

## Project Structure

```
mini-framework/
├── framework/          ← The framework itself
│   ├── index.js        ← Public API (single import point)
│   ├── vdom.js         ← Virtual DOM: h(), mount(), diff(), patch(), updateDOM()
│   ├── store.js        ← State: createStore(initialState)
│   ├── router.js       ← Routing: createRouter(routes)
│   └── events.js       ← EventBus: on(), off(), emit(), clear()
├── todo-app/           ← TodoMVC built with the framework
│   ├── index.html      ← Entry point
│   ├── app.js          ← App wiring (store + router + render loop)
│   ├── components.js   ← Pure render functions
│   └── style.css       ← TodoMVC CSS
├── docs/
│   └── README.md       ← Full framework documentation
└── README.md           ← This file
```

## Running the TodoMVC App

ES modules require an HTTP server. Pick any of these:

```bash
# Python (usually pre-installed)
python -m http.server 8080

# Node.js
npx serve .

# VS Code
# Install "Live Server" extension, right-click index.html → Open with Live Server
```

Then open: **http://localhost:8080/todo-app/**

## Quick Start (using the framework)

```js
import { h, mount, updateDOM, createStore, createRouter, EventBus } from './framework/index.js'

// Describe your UI as virtual nodes
const vnode = h('button', { onClick: () => alert('hi') }, ['Say hello'])

// Render to DOM
mount(document.getElementById('app'), vnode)
```

See [docs/README.md](docs/README.md) for the full API reference with examples.

## Documentation

The full documentation covers:

- How to create elements with `h()`
- How to add attributes and nest elements
- Declarative event handling (`onClick`, `onInput`, etc.)
- State management with `createStore`
- Client-side routing with `createRouter`
- The `EventBus` pub/sub system
- How the virtual DOM diffing algorithm works
- A complete counter app example

→ [Read the docs](docs/README.md)
