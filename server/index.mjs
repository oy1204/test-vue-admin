import http from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleApiRequest } from './routes.mjs'
import { startAlarmScheduler } from './store.mjs'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const rootDir = resolve(__dirname, '..')
const sharedDir = join(rootDir, 'shared')
const appsDir = join(rootDir, 'apps')

const HOST = process.env.STARSHIELD_HOST || '127.0.0.1'
const BASE_PORT = Number(process.env.STARSHIELD_PORT || 4400)

export const PORTS = {
  shell: BASE_PORT,
  iam: BASE_PORT + 1,
  device: BASE_PORT + 2,
  map: BASE_PORT + 3,
  config: BASE_PORT + 4,
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

const ALLOWED_ORIGINS = new Set(
  Object.values(PORTS).flatMap((p) => [`http://127.0.0.1:${p}`, `http://localhost:${p}`]),
)

const FRAME_ANCESTORS = [...ALLOWED_ORIGINS].join(' ')

function applyCorsAndFrameHeaders(req, res) {
  const origin = req.headers.origin
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Test-Reset')
  res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${FRAME_ANCESTORS}`)
}

function serveStaticFile(res, filePath) {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not Found')
    return
  }
  const ext = extname(filePath)
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  })
  res.end(readFileSync(filePath))
}

function safeResolve(baseDir, reqPath) {
  const cleaned = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '')
  const target = resolve(baseDir, '.' + (cleaned.startsWith('/') ? cleaned : '/' + cleaned))
  if (!target.startsWith(baseDir)) return null
  return target
}

function createMicroAppServer(appName, port) {
  const appDir = join(appsDir, appName)
  const server = http.createServer(async (req, res) => {
    applyCorsAndFrameHeaders(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const url = new URL(req.url, `http://${HOST}:${port}`)

    // Runtime port config injected for frontend micro-apps
    if (url.pathname === '/runtime-config.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' })
      res.end(
        `window.__STARSHIELD_CONFIG__ = ${JSON.stringify({
          host: HOST,
          ports: PORTS,
          apiBase: `http://${HOST}:${PORTS.shell}`,
          apps: {
            shell: `http://${HOST}:${PORTS.shell}`,
            iam: `http://${HOST}:${PORTS.iam}`,
            device: `http://${HOST}:${PORTS.device}`,
            map: `http://${HOST}:${PORTS.map}`,
            config: `http://${HOST}:${PORTS.config}`,
          },
        })};`,
      )
      return
    }

    // API Gateway hosted on Shell port (and also reachable cleanly from all micro-apps via CORS)
    if (appName === 'shell' && url.pathname.startsWith('/api/')) {
      try {
        await handleApiRequest(req, res, url)
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: err?.message || 'Internal Server Error' }))
      }
      return
    }

    // Shared static assets
    if (url.pathname.startsWith('/shared/')) {
      const target = safeResolve(sharedDir, url.pathname.slice('/shared'.length))
      if (target) return serveStaticFile(res, target)
    }

    // Same-origin fallback routes on Shell (/micro/<app>/...) for comparative testing
    if (appName === 'shell' && url.pathname.startsWith('/micro/')) {
      const parts = url.pathname.slice('/micro/'.length).split('/')
      const subApp = parts[0]
      if (['iam', 'device', 'map', 'config'].includes(subApp)) {
        const rest = '/' + parts.slice(1).join('/')
        const subDir = join(appsDir, subApp)
        const target = safeResolve(subDir, rest === '/' ? '/index.html' : rest)
        if (target && existsSync(target) && statSync(target).isFile()) {
          return serveStaticFile(res, target)
        }
        return serveStaticFile(res, join(subDir, 'index.html'))
      }
    }

    const reqPath = url.pathname === '/' ? '/index.html' : url.pathname
    const target = safeResolve(appDir, reqPath)
    if (target && existsSync(target) && statSync(target).isFile()) {
      return serveStaticFile(res, target)
    }
    return serveStaticFile(res, join(appDir, 'index.html'))
  })

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart)
    server.listen(port, HOST, () => resolveStart(server))
  })
}

export async function startAllServers() {
  startAlarmScheduler()
  const servers = await Promise.all([
    createMicroAppServer('shell', PORTS.shell),
    createMicroAppServer('iam', PORTS.iam),
    createMicroAppServer('device', PORTS.device),
    createMicroAppServer('map', PORTS.map),
    createMicroAppServer('config', PORTS.config),
  ])
  console.log(`[StarShield] 星盾安防微前端平台已启动：`)
  console.log(`  - Portal Shell (主框架 & API): http://${HOST}:${PORTS.shell}/`)
  console.log(`  - IAM 微应用 (组织/人员/用户/角色): http://${HOST}:${PORTS.iam}/`)
  console.log(`  - Device 微应用 (门禁/视频/播放器): http://${HOST}:${PORTS.device}/`)
  console.log(`  - Map 微应用 (电子地图GIS): http://${HOST}:${PORTS.map}/`)
  console.log(`  - Config 微应用 (系统配置/告警中心): http://${HOST}:${PORTS.config}/`)
  return servers
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  startAllServers().catch((err) => {
    console.error('[StarShield] 启动失败:', err)
    process.exit(1)
  })
}
