import { entityId, readPosition, setTransform, setEntitySize } from './utils.js'

function createBombLayer() {
  const bombNodes = new Map()

  function createNode(dom, id, mapSize) {
    const node = dom.bombs.ownerDocument.createElement('div')
    const fuse = dom.bombs.ownerDocument.createElement('span')
    node.className = 'game-entity game-bomb'
    fuse.className = 'game-bomb__fuse'
    node.append(fuse)
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.dataset.bombId = id
    node.dataset.entityId = id
    node.setAttribute('aria-hidden', 'true')
    setEntitySize(node, mapSize.width, mapSize.height)
    dom.bombs.append(node)
    return node
  }

  function reconcile(dom, bombs, mapSize) {
    const seen = new Set()

    bombs.forEach((bomb, index) => {
      const id = entityId(bomb, index, 'bomb')
      seen.add(id)
      let node = bombNodes.get(id)
      if (!node) {
        node = createNode(dom, id, mapSize)
        bombNodes.set(id, node)
      }

      const position = readPosition(bomb)
      setTransform(node, position.x, position.y)
      node.dataset.ownerId = String(bomb?.ownerId ?? '')
    })

    bombNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      bombNodes.delete(id)
    })
  }

  function resizeAll(width, height) {
    bombNodes.forEach(node => setEntitySize(node, width, height))
  }

  function getCount() {
    return bombNodes.size
  }

  function clearCache() {
    bombNodes.clear()
  }

  function destroy() {
    bombNodes.forEach(node => node.remove())
    bombNodes.clear()
  }

  return { reconcile, resizeAll, getCount, clearCache, destroy }
}

export { createBombLayer }
