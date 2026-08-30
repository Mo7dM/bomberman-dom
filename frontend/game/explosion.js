import { entityId, readPosition, setTransform, setEntitySize } from './utils.js'

function createExplosionLayer() {
  const explosionNodes = new Map()
  let nextExplosionExpiry = null

  function flatten(explosions, targetTime) {
    const cells = []
    nextExplosionExpiry = null

    explosions.forEach((explosion, explosionIndex) => {
      const expiresAt = Number(explosion?.expiresAt)
      if (Number.isFinite(expiresAt)) {
        if (expiresAt <= targetTime) return
        if (nextExplosionExpiry === null || expiresAt < nextExplosionExpiry) {
          nextExplosionExpiry = expiresAt
        }
      }

      const nested = explosion?.tiles ?? explosion?.cells
      if (Array.isArray(nested)) {
        const parentId = entityId(explosion, explosionIndex, 'explosion')
        nested.forEach((cell, cellIndex) => {
          const position = readPosition(cell)
          cells.push({
            ...cell,
            x: position.x,
            y: position.y,
            id: `${parentId}:${cell?.id ?? `${position.x}:${position.y}:${cellIndex}`}`
          })
        })
      } else {
        cells.push(explosion)
      }
    })

    return cells
  }

  function createNode(dom, id, mapSize) {
    const node = dom.explosions.ownerDocument.createElement('div')
    node.className = 'game-entity game-explosion'
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.dataset.explosionId = id
    node.dataset.entityId = id
    node.setAttribute('aria-hidden', 'true')
    setEntitySize(node, mapSize.width, mapSize.height)
    dom.explosions.append(node)
    return node
  }

  function reconcile(dom, explosions, targetTime, mapSize) {
    const cells = flatten(explosions, targetTime)
    const seen = new Set()

    cells.forEach((cell, index) => {
      const id = entityId(cell, index, 'explosion-cell')
      seen.add(id)
      let node = explosionNodes.get(id)
      if (!node) {
        node = createNode(dom, id, mapSize)
        explosionNodes.set(id, node)
      }

      const position = readPosition(cell)
      const direction = String(cell?.direction ?? cell?.kind ?? 'center').toLowerCase()
      setTransform(node, position.x, position.y)
      node.dataset.direction = direction
    })

    explosionNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      explosionNodes.delete(id)
    })
  }

  function getNextExpiry() {
    return nextExplosionExpiry
  }

  function resetExpiry() {
    nextExplosionExpiry = null
  }

  function resizeAll(width, height) {
    explosionNodes.forEach(node => setEntitySize(node, width, height))
  }

  function getCount() {
    return explosionNodes.size
  }

  function clearCache() {
    explosionNodes.clear()
  }

  function destroy() {
    explosionNodes.forEach(node => node.remove())
    explosionNodes.clear()
    nextExplosionExpiry = null
  }

  return { reconcile, getNextExpiry, resetExpiry, resizeAll, getCount, clearCache, destroy }
}

export { createExplosionLayer }
