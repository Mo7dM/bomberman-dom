import { finiteNumber, readPosition, tileType, normalizeMap } from './utils.js'

function createMapLayer() {
  let currentMap = null
  let mapDirty = false
  let mapTileNodes = []
  let mapTileTypes = []

  function setInitial(map) {
    currentMap = map
    mapDirty = true
  }

  function replaceOrPatch(message) {
    if (message?.map) {
      const map = normalizeMap(message.map)
      if (map) currentMap = map
    } else {
      patch(message?.changes)
    }
    mapDirty = true
  }

  function patch(changes) {
    if (!currentMap || !Array.isArray(changes)) return

    for (const change of changes) {
      const x = Math.floor(finiteNumber(change?.x, -1))
      const y = Math.floor(finiteNumber(change?.y, -1))
      if (x < 0 || y < 0 || x >= currentMap.width || y >= currentMap.height) continue
      currentMap.tiles[y * currentMap.width + x] = tileType(change?.tile ?? change?.type)
    }

    mapDirty = true
  }

  function syncBlocks(blocks) {
    if (!currentMap || !Array.isArray(blocks)) return
    const occupied = new Set()

    blocks.forEach(block => {
      const position = readPosition(block)
      const x = Math.floor(position.x)
      const y = Math.floor(position.y)
      if (x < 0 || y < 0 || x >= currentMap.width || y >= currentMap.height) return
      occupied.add(y * currentMap.width + x)
    })

    currentMap.tiles.forEach((type, index) => {
      if (type === 'block' && !occupied.has(index)) currentMap.tiles[index] = 'floor'
    })

    occupied.forEach(index => {
      if (currentMap.tiles[index] !== 'wall') currentMap.tiles[index] = 'block'
    })
    mapDirty = true
  }

  function isDirty() {
    return mapDirty
  }

  function getSize() {
    return { width: currentMap?.width, height: currentMap?.height }
  }

  function apply(dom) {
    if (!dom || !currentMap) return

    const { width, height, tiles } = currentMap
    dom.arena.style.setProperty('--map-width', String(width))
    dom.arena.style.setProperty('--map-height', String(height))
    dom.map.style.gridTemplateColumns = `repeat(${width}, minmax(0, 1fr))`
    dom.map.style.gridTemplateRows = `repeat(${height}, minmax(0, 1fr))`

    if (mapTileNodes.length !== tiles.length) {
      const documentRef = dom.map.ownerDocument
      const fragment = documentRef.createDocumentFragment()
      mapTileNodes = new Array(tiles.length)
      mapTileTypes = new Array(tiles.length)

      for (let index = 0; index < tiles.length; index += 1) {
        const node = documentRef.createElement('div')
        const x = index % width
        const y = Math.floor(index / width)
        node.className = 'game-tile'
        node.dataset.x = String(x)
        node.dataset.y = String(y)
        node.setAttribute('role', 'gridcell')
        node.setAttribute('aria-hidden', 'true')
        mapTileNodes[index] = node
        fragment.append(node)
      }

      dom.map.replaceChildren(fragment)
      dom.map.setAttribute('role', 'grid')
      dom.map.setAttribute('aria-rowcount', String(height))
      dom.map.setAttribute('aria-colcount', String(width))
    }

    for (let index = 0; index < tiles.length; index += 1) {
      const type = tiles[index]
      if (mapTileTypes[index] === type) continue
      const node = mapTileNodes[index]
      node.className = `game-tile game-tile--${type}`
      node.dataset.tile = type
      mapTileTypes[index] = type
    }

    ;[dom.powerUps, dom.bombs, dom.explosions, dom.players].forEach(layer => {
      layer.style.setProperty('--map-width', String(width))
      layer.style.setProperty('--map-height', String(height))
    })

    mapDirty = false
  }

  // Called when bindDom() detects the arena was replaced: the old tile
  // nodes are already gone with it, so just drop the cache (no removal)
  // and mark dirty so apply() rebuilds fresh under the new arena.
  function clearNodesOnRebind() {
    mapTileNodes = []
    mapTileTypes = []
    mapDirty = Boolean(currentMap)
  }

  function markDirtyIfMapExists() {
    mapDirty = Boolean(currentMap)
  }

  function destroy() {
    mapTileNodes.forEach(node => node.remove())
    mapTileNodes = []
    mapTileTypes = []
    currentMap = null
    mapDirty = false
  }

  return {
    setInitial,
    replaceOrPatch,
    syncBlocks,
    isDirty,
    getSize,
    apply,
    clearNodesOnRebind,
    markDirtyIfMapExists,
    destroy
  }
}

export { createMapLayer }
