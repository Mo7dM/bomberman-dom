import { h } from '../framework/index.js'

function Header(actions) {
  let inputValue = ''

  return h('header', { class: 'header' }, [
    h('h1', {}, ['todos']),
    h('input', {
      class: 'new-todo',
      placeholder: 'What needs to be done?',
      autofocus: true,
      onInput: (e) => { inputValue = e.target.value },
      onKeydown: (e) => {
        if (e.key === 'Enter') {
          const text = e.target.value.trim()
          if (text) {
            actions.addTodo(text)
            e.target.value = ''
            inputValue = ''
          }
        }
      }
    }, [])
  ])
}

function TodoItem(todo, actions) {
  let liClass = ''
  if (todo.completed) liClass += 'completed'
  if (todo.editing) liClass += (liClass ? ' ' : '') + 'editing'

  const viewChildren = [
    h('input', {
      class: 'toggle',
      type: 'checkbox',
      checked: todo.completed,
      onChange: () => actions.toggleTodo(todo.id)
    }, []),
    h('label', {
      onDblclick: () => actions.startEdit(todo.id)
    }, [todo.text]),
    h('button', {
      class: 'destroy',
      onClick: () => actions.deleteTodo(todo.id)
    }, [])
  ]

  const children = [h('div', { class: 'view' }, viewChildren)]

  if (todo.editing) {
    children.push(
      h('input', {
        class: 'edit',
        value: todo.text,
        autofocus: true,
        onBlur: (e) => {
          actions.editTodo(todo.id, e.target.value)
        },
        onKeydown: (e) => {
          if (e.key === 'Enter') {
            actions.editTodo(todo.id, e.target.value)
          } else if (e.key === 'Escape') {
            actions.cancelEdit(todo.id)
          }
        }
      }, [])
    )
  }

  return h('li', { class: liClass, key: todo.id }, children)
}

function Main(state, actions) {
  const visibleTodos = state.todos.filter(todo => {
    if (state.filter === 'active') return !todo.completed
    if (state.filter === 'completed') return todo.completed
    return true
  })

  const allCompleted = state.todos.length > 0 && state.todos.every(t => t.completed)

  return h('section', { class: 'main' }, [
    h('input', {
      id: 'toggle-all',
      class: 'toggle-all',
      type: 'checkbox',
      checked: allCompleted,
      onChange: (e) => actions.toggleAll(e.target.checked)
    }, []),
    h('label', { for: 'toggle-all' }, ['Mark all as complete']),
    h('ul', { class: 'todo-list' }, visibleTodos.map(todo => TodoItem(todo, actions)))
  ])
}

function Footer(state, actions, router) {
  const activeCount = state.todos.filter(t => !t.completed).length
  const hasCompleted = state.todos.some(t => t.completed)
  const itemWord = activeCount === 1 ? 'item' : 'items'

  const filterLinks = [
    { label: 'All', path: '/', filter: 'all' },
    { label: 'Active', path: '/active', filter: 'active' },
    { label: 'Completed', path: '/completed', filter: 'completed' }
  ].map(({ label, path, filter }) =>
    h('li', {}, [
      h('a', {
        class: state.filter === filter ? 'selected' : '',
        href: '#' + path,
        onClick: (e) => {
          e.preventDefault()
          router.navigate(path)
        }
      }, [label])
    ])
  )

  const children = [
    h('span', { class: 'todo-count' }, [
      h('strong', {}, [String(activeCount)]),
      ' ' + itemWord + ' left'
    ]),
    h('ul', { class: 'filters' }, filterLinks)
  ]

  if (hasCompleted) {
    children.push(
      h('button', {
        class: 'clear-completed',
        onClick: () => actions.clearCompleted()
      }, ['Clear completed'])
    )
  }

  return h('footer', { class: 'footer' }, children)
}

function App(state, actions, router) {
  const children = [Header(actions)]

  if (state.todos.length > 0) {
    children.push(Main(state, actions))
    children.push(Footer(state, actions, router))
  }

  return h('section', { class: 'todoapp' }, children)
}

export { App }
