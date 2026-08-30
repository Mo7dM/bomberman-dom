import {
  finiteNumber,
  positiveInteger,
  setText,
  setTransform,
  setEntitySize,
  queryFrom,
  formatSpeed,
  PLAYER_COLORS
} from './utils.js'

function createPlayerLayer({ root, getLocalPlayerId }) {
  const playerMetadata = new Map()
  const playerNodes = new Map()
  const hudRows = new Map()
  const generatedHudRows = new Set()

  function setMetadata(players) {
    playerMetadata.clear()
    players.forEach(player => {
      if (player?.id !== undefined && player?.id !== null) {
        playerMetadata.set(String(player.id), { ...player })
      }
    })
  }

  function createNode(dom, player, mapSize) {
    const node = dom.players.ownerDocument.createElement('div')
    const shadow = dom.players.ownerDocument.createElement('span')
    const body = dom.players.ownerDocument.createElement('div')
    const face = dom.players.ownerDocument.createElement('span')
    const name = dom.players.ownerDocument.createElement('span')
    node.className = 'game-entity game-player'
    shadow.className = 'game-player__shadow'
    body.className = 'game-player__body'
    face.className = 'game-player__face'
    face.textContent = '•‿•'
    name.className = 'game-player__name'
    body.append(face)
    node.append(shadow, body, name)
    node.style.position = 'absolute'
    node.style.left = '0'
    node.style.top = '0'
    node.style.willChange = 'transform'
    node.dataset.playerId = String(player.id)
    node.dataset.entityId = String(player.id)
    setEntitySize(node, mapSize.width, mapSize.height)
    dom.players.append(node)
    return node
  }

  function updateNode(node, player) {
    const id = String(player.id)
    const metadata = playerMetadata.get(id) || {}
    const nickname = player.nickname ?? metadata.nickname ?? 'Player'
    const alive = player.alive !== false && player.eliminated !== true
    const eliminated = player.eliminated === true
    const invulnerable = player.invulnerable === true
    const slot = positiveInteger(player.slot ?? metadata.slot, 0)
    const lives = Math.max(0, finiteNumber(player.lives ?? metadata.lives, 3))

    setText(node.querySelector('.game-player__name'), nickname)
    node.classList.toggle('game-player--local', id === getLocalPlayerId())
    node.classList.toggle('game-player--dead', !alive)
    node.classList.toggle('game-player--eliminated', eliminated)
    node.classList.toggle('game-player--invulnerable', invulnerable)
    node.dataset.alive = String(alive)
    node.dataset.lives = String(lives)
    node.dataset.slot = String(slot)
    node.style.setProperty('--player-color', PLAYER_COLORS[slot % PLAYER_COLORS.length])
    node.setAttribute('aria-label', `${nickname}, ${lives} lives`)
  }

  function findHudRow(dom, id) {
    if (!dom) return null
    const hudRoot = queryFrom(root, '#game-hud, [data-game-hud]') || root
    const candidates = typeof hudRoot?.querySelectorAll === 'function'
      ? hudRoot.querySelectorAll('[data-player-hud][data-player-id]')
      : []
    for (const candidate of candidates) {
      if (candidate.dataset.playerId === id) return candidate
    }
    return null
  }

  function createHudRow(dom, id) {
    if (!dom?.hudList) return null
    const documentRef = dom.hudList.ownerDocument
    const row = documentRef.createElement('article')
    row.className = 'game-player-hud'
    row.dataset.playerHud = ''
    row.dataset.playerId = id

    const fields = [
      ['name', ''],
      ['lives', '0'],
      ['bombs', '1'],
      ['range', '1'],
      ['speed', '1'],
      ['status', '']
    ]
    fields.forEach(([field, value]) => {
      const span = documentRef.createElement('span')
      span.dataset[`hud${field[0].toUpperCase()}${field.slice(1)}`] = ''
      span.textContent = value
      row.append(span)
    })

    dom.hudList.append(row)
    generatedHudRows.add(row)
    return row
  }

  function updateHud(dom, player) {
    if (!dom || player?.id === undefined || player?.id === null) return
    const id = String(player.id)
    let row = hudRows.get(id)
    if (!row?.isConnected) {
      row = findHudRow(dom, id) || createHudRow(dom, id)
      if (row) hudRows.set(id, row)
    }

    const metadata = playerMetadata.get(id) || {}
    const nickname = player.nickname ?? metadata.nickname ?? 'Player'
    const lives = Math.max(0, finiteNumber(player.lives ?? metadata.lives, 3))
    const maxBombs = Math.max(1, finiteNumber(player.maxBombs, 1))
    const range = Math.max(1, finiteNumber(player.bombRange, 1))
    const status = player.eliminated
      ? 'Eliminated'
      : player.alive === false
        ? 'Respawning'
        : 'Alive'

    if (row) {
      row.classList.toggle('game-player-hud--local', id === getLocalPlayerId())
      row.classList.toggle('game-player-hud--eliminated', player.eliminated === true)
      setText(row.querySelector('[data-hud-name]'), nickname)
      setText(row.querySelector('[data-hud-lives]'), lives)
      setText(row.querySelector('[data-hud-bombs]'), maxBombs)
      setText(row.querySelector('[data-hud-range]'), range)
      setText(row.querySelector('[data-hud-speed]'), formatSpeed(player.speed))
      setText(row.querySelector('[data-hud-status]'), status)
    }

    if (id === getLocalPlayerId()) updateLocalHud(player, status)
  }

  function updateLocalHud(player, status) {
    setText(queryFrom(root, '#hud-lives, [data-local-lives]'), Math.max(0, finiteNumber(player.lives, 0)))
    setText(queryFrom(root, '#hud-bombs, [data-local-bombs]'), Math.max(1, finiteNumber(player.maxBombs, 1)))
    setText(queryFrom(root, '#hud-range, [data-local-range]'), Math.max(1, finiteNumber(player.bombRange, 1)))
    setText(queryFrom(root, '#hud-speed, [data-local-speed]'), formatSpeed(player.speed))
    setText(queryFrom(root, '#hud-player-status, [data-local-status]'), status)
  }

  function reconcile(dom, players, mapSize) {
    const seen = new Set()

    players.forEach(player => {
      if (player?.id === undefined || player?.id === null) return
      const id = String(player.id)
      seen.add(id)
      let node = playerNodes.get(id)
      if (!node) {
        node = createNode(dom, player, mapSize)
        playerNodes.set(id, node)
      }
      updateNode(node, player)
      updateHud(dom, player)
    })

    playerNodes.forEach((node, id) => {
      if (seen.has(id)) return
      node.remove()
      playerNodes.delete(id)
    })
  }

  function updatePosition(id, x, y) {
    const node = playerNodes.get(id)
    if (!node) return
    setTransform(node, x, y)
  }

  function resizeAll(width, height) {
    playerNodes.forEach(node => setEntitySize(node, width, height))
  }

  function getCount() {
    return playerNodes.size
  }

  // Called on a dom rebind: the old nodes are already gone with the
  // disconnected arena, so drop the cache without removing anything.
  function clearCache() {
    playerNodes.clear()
    hudRows.clear()
    generatedHudRows.clear()
  }

  function destroy() {
    playerNodes.forEach(node => node.remove())
    playerNodes.clear()
    generatedHudRows.forEach(row => row.remove())
    generatedHudRows.clear()
    hudRows.clear()
    playerMetadata.clear()
  }

  return {
    setMetadata,
    reconcile,
    updatePosition,
    resizeAll,
    getCount,
    clearCache,
    destroy
  }
}

export { createPlayerLayer }
