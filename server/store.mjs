import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInitialState } from './seed.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const dataDir = join(__dirname, '..', 'data')
const dbFile = join(dataDir, 'state.json')

mkdirSync(dataDir, { recursive: true })

let state = null
const sseClients = new Set()
let alarmCounter = 2000
let pushTimer = null

state = loadState()

function loadState() {
  if (existsSync(dbFile)) {
    try {
      const parsed = JSON.parse(readFileSync(dbFile, 'utf8'))
      if (parsed && Array.isArray(parsed.orgs) && Array.isArray(parsed.users)) {
        return parsed
      }
    } catch {
      // fall back to fresh seed
    }
  }
  const fresh = createInitialState()
  persistState(fresh)
  return fresh
}

export function persistState(next = state) {
  state = next
  const tmp = dbFile + '.tmp'
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmp, dbFile)
}

export function getState() {
  return state
}

export function resetState() {
  const fresh = createInitialState()
  persistState(fresh)
  broadcastEvent('reset', { seededAt: fresh.meta.seededAt })
  return fresh
}

export function addAudit(operator, module, action, detail) {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  state.auditLogs.unshift({
    id: 'aud-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
    time: now,
    operator: operator || 'system',
    module,
    action,
    detail,
  })
  if (state.auditLogs.length > 200) state.auditLogs.length = 200
  persistState()
}

export function registerSseClient(res) {
  sseClients.add(res)
  res.on('close', () => {
    sseClients.delete(res)
  })
}

export function broadcastEvent(event, payload) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const res of sseClients) {
    try {
      res.write(frame)
    } catch {
      sseClients.delete(res)
    }
  }
}

const ALARM_TEMPLATES = [
  {
    level: 'critical',
    type: '非法尾随闯入',
    deviceId: 'ac-2',
    message: '双目红外检测到单次刷卡双人通行，请立即复核现场画面',
  },
  {
    level: 'warning',
    type: '门禁读卡器通信抖动',
    deviceId: 'ac-1',
    message: 'RS485 总线响应延迟超过 1200ms，已自动重连',
  },
  {
    level: 'critical',
    type: '重点区域越界侦测',
    deviceId: 'cam-4',
    message: '核心机房冷通道警戒线触发 AI 人形入侵事件',
  },
  {
    level: 'warning',
    type: '视频存储写入告警',
    deviceId: 'cam-1',
    message: '通道 2 码率波动，录像缓存队列偏高',
  },
  {
    level: 'info',
    type: '非工作时段刷卡提醒',
    deviceId: 'ac-5',
    message: '独立研究院南门检测到夜间通行记录',
  },
]

export function emitSimulatedAlarm(templateIndex) {
  const tpl = ALARM_TEMPLATES[
    typeof templateIndex === 'number'
      ? templateIndex % ALARM_TEMPLATES.length
      : alarmCounter % ALARM_TEMPLATES.length
  ]
  alarmCounter += 1
  const dev =
    state.accessDevices.find((d) => d.id === tpl.deviceId) ||
    state.videoDevices.find((d) => d.id === tpl.deviceId) ||
    state.accessDevices[0]

  const alarm = {
    id: 'alm-' + alarmCounter,
    level: tpl.level,
    type: tpl.type,
    deviceId: dev.id,
    deviceName: dev.name,
    orgId: dev.orgId,
    floor: dev.floor || 'campus',
    message: tpl.message,
    status: 'unhandled',
    createdAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
    handledBy: '',
    handledNote: '',
  }
  state.alarms.unshift(alarm)
  if (state.alarms.length > 100) state.alarms.length = 100
  persistState()
  broadcastEvent('alarm', alarm)
  return alarm
}

export function startAlarmScheduler() {
  if (pushTimer) clearInterval(pushTimer)
  let tick = 0
  pushTimer = setInterval(() => {
    tick += 1
    // Heartbeat keep-alive for SSE clients
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n')
      } catch {
        sseClients.delete(res)
      }
    }
    const cfg = state.config
    if (!cfg.alarmPushEnabled || sseClients.size === 0) return
    const intervalSec = Math.max(8, Number(cfg.alarmPushIntervalSec) || 22)
    if (tick % intervalSec === 0) {
      emitSimulatedAlarm()
    }
  }, 1000)
}
