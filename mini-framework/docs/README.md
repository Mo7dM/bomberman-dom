# Mini Framework — Documentation

A lightweight vanilla JavaScript framework with Virtual DOM, routing, state management, and a custom event system. No dependencies, no build step required (just a local HTTP server).

---

## Table of Contents

1. [Overview](#overview)
2. [Getting Started](#getting-started)
3. [DOM Abstraction — Virtual DOM](#dom-abstraction--virtual-dom)
   - [Creating an element](#creating-an-element)
   - [Adding attributes](#adding-attributes)
   - [Nesting elements](#nesting-elements)
   - [Event handling on elements](#event-handling-on-elements)
   - [Mounting and updating](#mounting-and-updating)
4. [State Management](#state-management)
5. [Routing](#routing)
6. [EventBus — Custom Event System](#eventbus--custom-event-system)
7. [How It All Works](#how-it-all-works)
8. [Full App Example](#full-app-example)

---

## Overview

The framework has four modules:

| Module | Purpose |
|--------|---------|
| `vdom.js` | Represent the DOM as plain JS objects and efficiently sync changes to the real DOM |
| `store.js` | Centralized state with `getState`, `setState`, and `subscribe` |
| `router.js` | Hash-based client-side routing (`#/`, `#/active`, etc.) |
| `events.js` | A pub/sub EventBus — a custom event system independent of native DOM events |

All four are available through a single import:

```js
import { h, mount, updateDOM, createStore, createRouter, EventBus } from '../framework/index.js'
```

The TodoMVC app uses the framework store from `framework/store.js`. The app
creates a store with its initial data, then updates that store only through the
framework API.

---

## Getting Started

The app uses ES modules, which require an HTTP server (browsers block module imports over `file://`).

```bash
# From the project root:
python -m http.server 8080
# then open: http://localhost:8080/todo-app/
```

Or use any other static file server (`npx serve`, VS Code Live Server, etc.).

---

## DOM Abstraction — Virtual DOM

Instead of writing HTML directly, you describe the DOM as JavaScript objects called **virtual nodes** (vnodes). The framework compares old and new vnode trees and updates only the real DOM nodes that actually changed.

A vnode looks like this:

```json
{
  "tag": "div",
  "attrs": { "class": "container" },
  "children": [...]
}
```

### Creating an element

Use `h(tag, attrs, children)` to create a vnode.

```js
import { h } from '../framework/index.js'

// A simple paragraph
const vnode = h('p', {}, ['Hello, world!'])

// A button with an id
const btn = h('button', { id: 'my-btn' }, ['Click me'])

// A self-closing input
const input = h('input', { type: 'text', placeholder: 'Enter text...' }, [])
```

`h()` always returns a plain JS object — it does **not** touch the real DOM.

### Adding attributes

Pass any HTML attribute as a key in the `attrs` object.

```js
// class, id, type, placeholder, href, for, style, data-* — all work
h('a', { href: '#/active', class: 'selected' }, ['Active'])

h('input', { type: 'checkbox', checked: true }, [])

h('li', { class: 'todo completed', 'data-id': '42' }, ['Buy milk'])

// Boolean attributes: pass true to set, false/null/undefined to remove
h('input', { disabled: true }, [])
h('input', { disabled: false }, [])  // attribute not added
```

### Nesting elements

Pass child vnodes in the `children` array. Strings are automatically converted to text nodes.

```js
h('ul', { class: 'todo-list' }, [
  h('li', { class: 'completed' }, ['Buy milk']),
  h('li', {}, ['Walk the dog']),
  h('li', {}, ['Write docs']),
])
```

You can nest as deeply as needed:

```js
h('section', { class: 'main' }, [
  h('ul', { class: 'todo-list' }, [
    h('li', {}, [
      h('div', { class: 'view' }, [
        h('input', { class: 'toggle', type: 'checkbox' }, []),
        h('label', {}, ['My task']),
        h('button', { class: 'destroy' }, [])
      ])
    ])
  ])
])
```

Conditional children: pass `null` or `false` — they are automatically filtered out.

```js
h('div', {}, [
  showHeader ? h('header', {}, ['Title']) : null,
  h('main', {}, ['Content'])
])
```

### Event handling on elements

Attach event listeners by using `on` + capitalized event name as an attribute key. The value is a handler function.

```js
// onClick, onInput, onKeydown, onChange, onBlur, onDblclick, onSubmit ...
h('button', {
  onClick: () => console.log('clicked!')
}, ['Click me'])

h('input', {
  type: 'text',
  onInput: (e) => console.log(e.target.value),
  onKeydown: (e) => {
    if (e.key === 'Enter') submitForm()
  }
}, [])

h('li', {
  onDblclick: () => startEditing(todo.id)
}, ['Double-click to edit'])
```

**Why this works differently from `addEventListener`:** The handler is declared as part of the vnode description, not attached imperatively. The framework manages attaching and removing listeners during the diff/patch cycle — old listeners are always removed before new ones are attached, preventing duplicate calls. Internally, listeners are stored on `el._handlers` so they can be cleaned up reliably.

### Mounting and updating

`mount(container, vnode)` renders a vnode tree into a real DOM element for the first time:

```js
import { mount } from '../framework/index.js'

const vnode = h('h1', {}, ['Hello!'])
const el = mount(document.getElementById('app'), vnode)
// #app now contains <h1>Hello!</h1>
```

`updateDOM(el, oldVNode, newVNode)` diffs two vnodes and patches the real DOM minimally:

```js
import { updateDOM } from '../framework/index.js'

const v1 = h('h1', {}, ['Hello!'])
const el = mount(document.getElementById('app'), v1)

const v2 = h('h1', {}, ['Hello, world!'])
const newEl = updateDOM(el, v1, v2)
// Only the text node is changed — the <h1> element itself is reused
```

Always use the **returned element** as your new root reference, since a root-level tag change will replace the element entirely.

---

## State Management

State is managed through a **store** — a single source of truth for your application data.

### Creating a store

```js
import { createStore } from '../framework/index.js'

// Create the store with the app's initial state
const store = createStore({ count: 0 })
```

### Reading state

```js
const state = store.getState()
console.log(state.count) // 0
```

`getState()` returns a frozen shallow copy — you cannot accidentally mutate the store's state.

### Updating state

```js
store.setState({ count: store.getState().count + 1 })
store.setState({ count: store.getState().count + 1 })
store.setState({ count: store.getState().count - 1 })
console.log(store.getState().count) // 1
```

`setState()` receives a partial state object and merges it into the current
state. For example:

```js
const state = store.getState()

store.setState({
  todos: [...state.todos, { id: 1, text: 'Buy milk', completed: false }]
})
```

### Subscribing to changes

```js
const unsubscribe = store.subscribe((newState, prevState) => {
  console.log('State changed:', newState)
  render() // re-render the UI
})

// Later, to stop listening:
unsubscribe()
```

The subscriber is called **every time** `setState()` is called, with the new
state and the previous state.

---

## Routing

The router maps URL hash paths to handler functions. When the URL changes, the matching handler is called.

```js
import { createRouter } from '../framework/index.js'

const router = createRouter({
  '/':          () => console.log('Home'),
  '/about':     () => console.log('About'),
  '/contact':   () => console.log('Contact'),
}, {
  notFound: (path) => console.log('404:', path)
})

// Start listening for URL changes and process the current URL
router.init()
```

### Navigating programmatically

```js
router.navigate('/about')
// Sets window.location.hash to '/about'
// The 'hashchange' event fires → router calls the '/about' handler
```

### Getting the current route

```js
const current = router.getCurrentRoute()
// Returns a string like '/', '/active', '/completed'
```

### Why hash-based routing?

The History API (`pushState`) is blocked by browsers when running under `file://` (a `SecurityError` is thrown). Hash routing (`#/path`) works everywhere — including directly opening an HTML file — because the hash part of the URL never triggers a page reload or server request.

TodoMVC uses `#/`, `#/active`, `#/completed` exactly matching this pattern.

---

## EventBus — Custom Event System

The `EventBus` is a publish/subscribe system for application-level events. It has **no relationship to the DOM** — it is a custom event registry in pure JavaScript.

This is fundamentally different from `addEventListener`:
- `addEventListener` attaches to a specific DOM element and fires on DOM events (click, keydown, etc.)
- `EventBus` operates on named string events, with no DOM element involved, and works across any part of your application

```js
import { EventBus } from '../framework/index.js'

// Subscribe to an event
const unsub = EventBus.on('user:login', (user) => {
  console.log('User logged in:', user.name)
})

// Publish an event
EventBus.emit('user:login', { name: 'Alice', id: 1 })
// → logs: "User logged in: Alice"

// Unsubscribe
unsub()
// or:
EventBus.off('user:login', myHandler)

// Remove all listeners for an event
EventBus.clear('user:login')
```

### When to use EventBus vs declarative `onClick`

| Scenario | Use |
|----------|-----|
| Respond to a button click in a component | `onClick` in vnode attrs |
| Communicate between two unrelated components | `EventBus` |
| Notify the router when something changes | `EventBus` |
| App-wide notifications (errors, success messages) | `EventBus` |

---

## How It All Works

### Virtual DOM diffing

When you call `updateDOM(el, oldVNode, newVNode)`, the framework:

1. Calls `diff(oldVNode, newVNode)` — a **pure function** that compares the two vnode trees and produces a patch descriptor. No DOM is touched here.
2. Calls `patch(el, patchDescriptor)` — applies the minimal set of real DOM changes.

Patch types:
- `SKIP` — nodes are identical, do nothing
- `UPDATE_TEXT` — text content changed, update `el.textContent`
- `UPDATE_ATTRS` — same tag, update changed attributes and re-attach changed event listeners
- `REPLACE` — tag changed (e.g., `div` → `span`), replace the whole element
- `CREATE` — new child that didn't exist before, create and append
- `REMOVE` — old child no longer needed, remove from DOM

Children are diffed by index (same position in the array). This is efficient for lists that are rendered in a consistent order.

### State → render loop

```
store.setState(patch)
  └→ framework merges patch into current state
  └→ subscribers called
       └→ render()
            └→ App(newState) → new vnode tree
            └→ updateDOM(el, oldVNode, newVNode)
                 └→ diff → patch descriptors
                 └→ patch → minimal real DOM mutations
```

Only the parts of the DOM that actually changed are touched. Everything else is left as-is.

### Event listener lifecycle

Event listeners declared as `onClick` etc. in vnode attrs are managed by the framework:

1. On `mount()` — listeners are attached via `addEventListener`; references stored in `el._handlers`
2. On `patch()` — old listeners are removed via `removeEventListener` using the stored references; new listeners are attached
3. This ensures no listener accumulation across re-renders

---

## Full App Example

A minimal counter app demonstrating all four features:

```js
import { h, mount, updateDOM, createStore, createRouter, EventBus } from '../framework/index.js'

// State
const store = createStore({ count: 0 })

// Router
const router = createRouter({
  '/':    () => EventBus.emit('route', 'home'),
  '/about': () => EventBus.emit('route', 'about'),
})

EventBus.on('route', (page) => console.log('Page:', page))

// Render
let vnode = null
let el = null

function render() {
  const { count } = store.getState()
  const next = h('div', {}, [
    h('h1', {}, [String(count)]),
    h('button', {
      onClick: () => store.setState({ count: store.getState().count + 1 })
    }, ['+']),
    h('button', {
      onClick: () => store.setState({ count: store.getState().count - 1 })
    }, ['-']),
  ])

  if (!vnode) {
    el = mount(document.getElementById('app'), next)
  } else {
    el = updateDOM(el, vnode, next)
  }
  vnode = next
}

store.subscribe(render)
router.init()
```
