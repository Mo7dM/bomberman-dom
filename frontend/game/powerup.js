import { entityId, readPosition, setTransform, setEntitySize, normalizePowerUpType, powerUpLabel } from './utils.js'

function createPowerUpLayer() {
  const powerUpNodes = new Map()

  function createNode(dom, id, mapSize) {
    const node = dom.powerUps.ownerDocument.createElement('div')
    node.className = 'game-entity game-powerup'
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.dataset.powerUpId = id
    node.dataset.entityId = id
    setEntitySize(node, mapSize.width, mapSize.height)
    dom.powerUps.append(node)
    return node
  }

  function reconcile(dom, powerUps, mapSize) {
    const seen = new Set()

    powerUps.forEach((powerUp, index) => {
      const id = entityId(powerUp, index, 'powerup')
      const type = normalizePowerUpType(powerUp?.type ?? powerUp?.kind)
      seen.add(id)
      let node = powerUpNodes.get(id)
      if (!node) {
        node = createNode(dom, id, mapSize)
        powerUpNodes.set(id, node)
      }

      const position = readPosition(powerUp)
      setTransform(node, position.x, position.y)
      node.className = `game-entity game-powerup game-powerup--${type}`
      node.dataset.powerUpType = type
      node.setAttribute('aria-label', powerUpLabel(type))
      node.title = powerUpLabel(type)
    })

    powerUpNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      powerUpNodes.delete(id)
    })
  }

  function resizeAll(width, height) {
    powerUpNodes.forEach(node => setEntitySize(node, width, height))
  }

  function getCount() {
    return powerUpNodes.size
  }

  function clearCache() {
    powerUpNodes.clear()
  }

  function destroy() {
    powerUpNodes.forEach(node => node.remove())
    powerUpNodes.clear()
  }

  return { reconcile, resizeAll, getCount, clearCache, destroy }
}

export { createPowerUpLayer }
