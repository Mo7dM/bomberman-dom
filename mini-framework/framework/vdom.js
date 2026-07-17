function hText(text) {
  return { tag: 'TEXT', text: String(text) }
}

function h(tag, attrs = {}, children = []) {
  const normalizedChildren = children
    .filter(c => c !== null && c !== undefined && c !== false)
    .map(c => (typeof c === 'string' || typeof c === 'number') ? hText(c) : c)

  return { tag, attrs, children: normalizedChildren }
}

function createRealNode(vnode) {
  if (vnode.tag === 'TEXT') {
    return document.createTextNode(vnode.text)
  }

  const el = document.createElement(vnode.tag)
  el._handlers = {}

  applyAttrs(el, {}, vnode.attrs || {})

  for (const child of (vnode.children || [])) {
    el.appendChild(createRealNode(child))
  }

  return el
}

function applyAttrs(el, oldAttrs, newAttrs) {
  // Remove old event listeners
  for (const key of Object.keys(oldAttrs)) {
    if (key.startsWith('on')) {
      const eventName = key.slice(2).toLowerCase()
      if (el._handlers[eventName]) {
        el.removeEventListener(eventName, el._handlers[eventName])
        delete el._handlers[eventName]
      }
    }
  }

  // Remove attrs no longer present
  for (const key of Object.keys(oldAttrs)) {
    if (key.startsWith('on') || key === 'key') continue
    if (!(key in newAttrs)) {
      if (key === 'class') el.className = ''
      else if (key === 'value') el.value = ''
      else if (key === 'checked') el.checked = false
      else el.removeAttribute(key)
    }
  }

  // Apply new attrs
  for (const [key, val] of Object.entries(newAttrs)) {
    if (key === 'key') continue

    if (key.startsWith('on')) {
      const eventName = key.slice(2).toLowerCase()
      el._handlers[eventName] = val
      el.addEventListener(eventName, val)
    } else if (key === 'class') {
      if (el.className !== val) el.className = val || ''
    } else if (key === 'value') {
      if (el.value !== String(val)) el.value = val
    } else if (key === 'checked') {
      el.checked = !!val
    } else if (key === 'autofocus') {
      // handled separately via requestAnimationFrame
    } else {
      if (val === false || val === null || val === undefined) {
        el.removeAttribute(key)
      } else if (val === true) {
        el.setAttribute(key, '')
      } else {
        el.setAttribute(key, val)
      }
    }
  }
}

function mount(container, vnode) {
  container.innerHTML = ''
  const el = createRealNode(vnode)
  container.appendChild(el)

  if (vnode.attrs && vnode.attrs.autofocus) {
    requestAnimationFrame(() => el.focus())
  }

  return el
}

// Returns a patch descriptor
function diff(oldVNode, newVNode) {
  if (!newVNode) return { type: 'REMOVE' }
  if (!oldVNode) return { type: 'CREATE', vnode: newVNode }

  if (oldVNode.tag === 'TEXT' && newVNode.tag === 'TEXT') {
    if (oldVNode.text === newVNode.text) return { type: 'SKIP' }
    return { type: 'UPDATE_TEXT', text: newVNode.text }
  }

  if (oldVNode.tag !== newVNode.tag) {
    return { type: 'REPLACE', vnode: newVNode }
  }

  // Same tag — check key mismatch
  const oldKey = oldVNode.attrs && oldVNode.attrs.key
  const newKey = newVNode.attrs && newVNode.attrs.key
  if (oldKey !== undefined && newKey !== undefined && oldKey !== newKey) {
    return { type: 'REPLACE', vnode: newVNode }
  }

  const attrPatches = diffAttrs(oldVNode.attrs || {}, newVNode.attrs || {})
  const childPatches = diffChildren(oldVNode.children || [], newVNode.children || [])

  return { type: 'UPDATE', oldVNode, newVNode, attrPatches, childPatches }
}

function diffAttrs(oldAttrs, newAttrs) {
  const patches = {}
  // attrs to add/update
  for (const key of Object.keys(newAttrs)) {
    if (newAttrs[key] !== oldAttrs[key]) patches[key] = newAttrs[key]
  }
  // attrs to remove
  for (const key of Object.keys(oldAttrs)) {
    if (!(key in newAttrs)) patches[key] = null
  }
  return patches
}

function diffChildren(oldChildren, newChildren) {
  const patches = []
  const maxLen = Math.max(oldChildren.length, newChildren.length)
  for (let i = 0; i < maxLen; i++) {
    patches.push(diff(oldChildren[i], newChildren[i]))
  }
  return patches
}

function patch(el, patchDesc) {
  if (!patchDesc || patchDesc.type === 'SKIP') return el

  if (patchDesc.type === 'REMOVE') {
    el.parentNode && el.parentNode.removeChild(el)
    return null
  }

  if (patchDesc.type === 'CREATE') {
    const newEl = createRealNode(patchDesc.vnode)
    if (patchDesc.vnode.attrs && patchDesc.vnode.attrs.autofocus) {
      requestAnimationFrame(() => newEl.focus())
    }
    return newEl
  }

  if (patchDesc.type === 'REPLACE') {
    const newEl = createRealNode(patchDesc.vnode)
    el.parentNode && el.parentNode.replaceChild(newEl, el)
    if (patchDesc.vnode.attrs && patchDesc.vnode.attrs.autofocus) {
      requestAnimationFrame(() => newEl.focus())
    }
    return newEl
  }

  if (patchDesc.type === 'UPDATE_TEXT') {
    el.textContent = patchDesc.text
    return el
  }

  if (patchDesc.type === 'UPDATE') {
    // Apply attribute patches
    const oldAttrs = patchDesc.oldVNode.attrs || {}
    const newAttrs = patchDesc.newVNode.attrs || {}
    applyAttrs(el, oldAttrs, newAttrs)

    if (newAttrs.autofocus && !oldAttrs.autofocus) {
      requestAnimationFrame(() => el.focus())
    }

    // Apply child patches
    const childPatches = patchDesc.childPatches
    const realChildren = Array.from(el.childNodes)

    for (let i = 0; i < childPatches.length; i++) {
      const cp = childPatches[i]
      const childEl = realChildren[i]

      if (cp.type === 'CREATE') {
        const newChildEl = createRealNode(cp.vnode)
        el.appendChild(newChildEl)
        if (cp.vnode.attrs && cp.vnode.attrs.autofocus) {
          requestAnimationFrame(() => newChildEl.focus())
        }
      } else if (cp.type === 'REMOVE') {
        childEl && el.removeChild(childEl)
      } else if (cp.type === 'REPLACE') {
        const newChildEl = createRealNode(cp.vnode)
        if (childEl) {
          el.replaceChild(newChildEl, childEl)
        } else {
          el.appendChild(newChildEl)
        }
        if (cp.vnode.attrs && cp.vnode.attrs.autofocus) {
          requestAnimationFrame(() => newChildEl.focus())
        }
      } else {
        patch(childEl, cp)
      }
    }

    return el
  }

  return el
}

function updateDOM(el, oldVNode, newVNode) {
  const patchDesc = diff(oldVNode, newVNode)
  const result = patch(el, patchDesc)
  // For REPLACE at root level, patch() replaces el in its parent but returns newEl.
  // The caller must use the returned element as the new root reference.
  return result !== null ? result : el
}

export { h, hText, mount, diff, patch, updateDOM }
