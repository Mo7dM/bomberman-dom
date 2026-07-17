import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { acceptWebSocket } from './websocket.js'
import { Lobby } from './lobby.js'

const currentDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(currentDirectory, '..')
const port = Number.parseInt(process.env.PORT || '8080', 10)
const lobby = new Lobby()

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
}

function resolvePublicFile(urlValue) {
  const url = new URL(urlValue, 'http://localhost')
  const pathname = decodeURIComponent(url.pathname)

  if (pathname === '/') return path.join(projectRoot, 'client', 'index.html')
  if (pathname.startsWith('/client/')) return path.join(projectRoot, pathname)
  if (pathname.startsWith('/mini-framework/framework/')) {
    return path.join(projectRoot, pathname)
  }
  return null
}

async function serveStatic(request, response) {
  const filePath = resolvePublicFile(request.url)
  if (!filePath || !filePath.startsWith(projectRoot + path.sep)) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Not found')
    return
  }

  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) throw new Error('Not a file')
    const body = await readFile(filePath)
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    })
    response.end(body)
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Not found')
  }
}

const server = http.createServer((request, response) => {
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' })
    response.end()
    return
  }
  serveStatic(request, response)
})

server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  if (pathname !== '/ws') {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
    return
  }

  const connection = acceptWebSocket(request, socket, head)
  if (connection) lobby.addConnection(connection)
})

server.listen(port, () => {
  console.log(`Bomberman DOM is running at http://localhost:${port}`)
})

function shutdown() {
  lobby.destroy()
  server.close(() => process.exit(0))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
