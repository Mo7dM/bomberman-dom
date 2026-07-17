import { mount, updateDOM, createStore, createRouter } from '../framework/index.js'
import { App } from './components.js'

const store = createStore({
  todos: [],
  filter: 'all',
  nextId: 1
})

let currentVNode = null
let rootEl = null

const router = createRouter({
  '/':          () => store.setState({ filter: 'all' }),
  '/active':    () => store.setState({ filter: 'active' }),
  '/completed': () => store.setState({ filter: 'completed' })
})

const actions = {
  addTodo(text) {
    const trimmed = text.trim()
    if (!trimmed) return

    const state = store.getState()
    store.setState({
      todos: [...state.todos, { id: state.nextId, text: trimmed, completed: false, editing: false }],
      nextId: state.nextId + 1
    })
  },

  toggleTodo(id) {
    const state = store.getState()
    store.setState({
      todos: state.todos.map(todo =>
        todo.id === id ? { ...todo, completed: !todo.completed } : todo
      )
    })
  },

  deleteTodo(id) {
    const state = store.getState()
    store.setState({
      todos: state.todos.filter(todo => todo.id !== id)
    })
  },

  startEdit(id) {
    const state = store.getState()
    store.setState({
      todos: state.todos.map(todo =>
        todo.id === id ? { ...todo, editing: true } : { ...todo, editing: false }
      )
    })
  },

  editTodo(id, text) {
    const trimmed = text.trim()
    const state = store.getState()

    if (!trimmed) {
      store.setState({
        todos: state.todos.filter(todo => todo.id !== id)
      })
      return
    }

    store.setState({
      todos: state.todos.map(todo =>
        todo.id === id ? { ...todo, text: trimmed, editing: false } : todo
      )
    })
  },

  cancelEdit(id) {
    const state = store.getState()
    store.setState({
      todos: state.todos.map(todo =>
        todo.id === id ? { ...todo, editing: false } : todo
      )
    })
  },

  toggleAll(completed) {
    const state = store.getState()
    store.setState({
      todos: state.todos.map(todo => ({ ...todo, completed }))
    })
  },

  clearCompleted() {
    const state = store.getState()
    store.setState({
      todos: state.todos.filter(todo => !todo.completed)
    })
  }
}

function render() {
  const state = store.getState()
  const newVNode = App(state, actions, router)
  const container = document.getElementById('app')

  if (currentVNode === null) {
    rootEl = mount(container, newVNode)
  } else {
    rootEl = updateDOM(rootEl, currentVNode, newVNode)
  }

  currentVNode = newVNode
}

store.subscribe(render)
router.init()
