function createStore(initialState = {}) {
  let state = { ...initialState }
  const subscribers = []

  return {
    getState() {
      return Object.freeze({ ...state })
    },

    setState(patch = {}) {
      const prev = state
      const nextPatch = typeof patch === 'function' ? patch(this.getState()) : patch
      state = { ...state, ...nextPatch }
      subscribers.forEach(cb => cb(this.getState(), prev))
    },

    subscribe(cb) {
      if (typeof cb !== 'function') {
        throw new TypeError('store.subscribe(cb) expects a function')
      }
      subscribers.push(cb)
      return () => {
        const i = subscribers.indexOf(cb)
        if (i > -1) subscribers.splice(i, 1)
      }
    }
  }
}

export { createStore }
