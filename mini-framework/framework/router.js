function parseHash(hash) {
  if (!hash || hash === '#' || hash === '#/') return '/'
  const path = hash.startsWith('#') ? hash.slice(1) : hash
  return path.startsWith('/') ? path : '/' + path
}

function createRouter(routes, options = {}) {
  let currentRoute = '/'
  let initialized = false

  function resolve() {
    const path = parseHash(window.location.hash)
    currentRoute = path
    const handler = routes[path] || options.notFound || null
    if (handler) handler(path)
  }

  function onHashChange() {
    resolve()
  }

  return {
    init() {
      if (initialized) return
      initialized = true
      window.addEventListener('hashchange', onHashChange)
      resolve()
    },

    navigate(path) {
      const hash = path.startsWith('/') ? path : '/' + path
      window.location.hash = hash
      // hashchange fires automatically
    },

    getCurrentRoute() {
      return currentRoute
    },

    destroy() {
      window.removeEventListener('hashchange', onHashChange)
      initialized = false
    }
  }
}

export { createRouter, parseHash }
