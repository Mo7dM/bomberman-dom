const EventBus = (() => {
  const registry = {}

  return {
    on(event, cb) {
      if (!registry[event]) registry[event] = []
      registry[event].push(cb)
      return () => this.off(event, cb)
    },

    off(event, cb) {
      if (!registry[event]) return
      registry[event] = registry[event].filter(fn => fn !== cb)
    },

    emit(event, ...args) {
      if (!registry[event]) return
      registry[event].slice().forEach(cb => cb(...args))
    },

    clear(event) {
      delete registry[event]
    }
  }
})()

export { EventBus }
