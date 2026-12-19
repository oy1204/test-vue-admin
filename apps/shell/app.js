import { escapeHtml, getRuntimeConfig, showToast } from '/shared/micro-sdk.js'

const runtime = getRuntimeConfig()
const useSameOrigin = new URLSearchParams(window.location.search).get('mode') === 'same-origin'

const MENU_GROUPS = [
  {
    title: '组织与身份中心',
    app: 'iam',
    port: runtime.ports?.iam || 4401,
    items: [
      { key: 'iam:orgs', app: 'iam', tab: 'orgs', label: '多级组织管理', perm: 'org:view' },
      { key: 'iam:personnel', app: 'iam', tab: 'personnel', label: '人员档案管理', perm: 'personnel:view' },
      { key: 'iam:users', app: 'iam', tab: 'users', label: '系统用户管理', perm: 'user:view' },
      { key: 'iam:roles', app: 'iam', tab: 'roles', label: '角色与权限', perm: 'role:view' },
    ],
  },
  {
    title: '门禁与视频中心',
    app: 'device',
    port: runtime.ports?.device || 4402,
    items: [
      { key: 'device:access', app: 'device', tab: 'access', label: '门禁设备管理', perm: 'access:view' },
      { key: 'device:access-groups', app: 'device', tab: 'access-groups', label: '权限组与通行验证', perm: 'access:view' },
      { key: 'device:video', app: 'device', tab: 'video', label: '视频监控设备', perm: 'video:view' },
    ],
  },
  {
    title: '电子地图指挥',
    app: 'map',
    port: runtime.ports?.map || 4403,
    items: [{ key: 'map:gis', app: 'map', tab: 'gis', label: '园区电子地图', perm: 'map:view' }],
  },
  {
    title: '系统与告警中心',
    app: 'config',
    port: runtime.ports?.config || 4404,
    items: [
      { key: 'config:alarms', app: 'config', tab: 'alarms', label: '告警处置中心', perm: 'alarm:view' },
      { key: 'config:system-config', app: 'config', tab: 'system-config', label: '系统参数配置', perm: 'config:view' },
      { key: 'config:audit', app: 'config', tab: 'audit', label: '操作审计日志', perm: 'config:view' },
    ],
  },
]

const ALL_ITEMS = MENU_GROUPS.flatMap((g) => g.items)

const appState = {
  token: sessionStorage.getItem('starshield_token') || '',
  user: null,
  config: null,
  reminders: [],
  unreadAlarms: 0,
  openTabs: [], // [{ key, app, tab, label, iframeEl }]
  activeTabKey: '',
  eventSource: null,
  heartbeatTimer: null,
  criticalMuted: false,
  lastCriticalAlarm: null,
}

const el = (id) => document.getElementById(id)

function getMicroUrl(app, tab, extra = {}) {
  const params = new URLSearchParams({ tab })
  if (extra.focusDeviceId) params.set('focusDeviceId', extra.focusDeviceId)
  if (useSameOrigin) {
    return `/micro/${app}/index.html?${params.toString()}`
  }
  const base = runtime.apps[app] || `http://127.0.0.1:${runtime.ports?.[app] || 4401}`
  return `${base}/index.html?${params.toString()}`
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) }
  if (appState.token) headers.Authorization = `Bearer ${appState.token}`
  if (options.body && typeof options.body !== 'string') headers['Content-Type'] = 'application/json'
  const res = await fetch(path, {
    ...options,
    headers,
    body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`)
    err.status = res.status
    throw err
  }
  return data
}

function hasPerm(perm) {
  return Boolean(appState.user?.permissions?.includes(perm))
}

function renderSidebar() {
  const nav = el('sidebar-nav')
  nav.innerHTML = ''
  for (const grp of MENU_GROUPS) {
    const visibleItems = grp.items.filter((i) => hasPerm(i.perm))
    if (!visibleItems.length) continue
    const groupDiv = document.createElement('div')
    groupDiv.className = 'nav-group'
    groupDiv.innerHTML = `<div class="nav-group-title"><span>${escapeHtml(grp.title)}</span><span class="nav-port-tag">:${grp.port}</span></div>`
    for (const item of visibleItems) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'nav-item' + (appState.activeTabKey === item.key ? ' active' : '')
      btn.dataset.menuKey = item.key
      btn.textContent = item.label
      btn.addEventListener('click', () => openTab(item.key))
      groupDiv.appendChild(btn)
    }
    nav.appendChild(groupDiv)
  }
}

function renderTabBar() {
  const list = el('tab-list')
  list.innerHTML = ''
  for (const t of appState.openTabs) {
    const pill = document.createElement('div')
    pill.className = 'tab-pill' + (t.key === appState.activeTabKey ? ' active' : '')
    pill.setAttribute('role', 'tab')
    pill.setAttribute('aria-selected', String(t.key === appState.activeTabKey))
    pill.dataset.tabKey = t.key
    pill.innerHTML = `<span>${escapeHtml(t.label)}</span>`
    pill.addEventListener('click', () => activateTab(t.key))

    if (appState.openTabs.length > 1) {
      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'tab-close'
      closeBtn.setAttribute('aria-label', `关闭 ${t.label}`)
      closeBtn.textContent = '×'
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        closeTab(t.key)
      })
      pill.appendChild(closeBtn)
    }
    list.appendChild(pill)
  }
}

function postAuthToFrame(iframeEl, tabObj, extra = {}) {
  if (!iframeEl || !iframeEl.contentWindow) return
  iframeEl.contentWindow.postMessage(
    {
      type: 'STARSHIELD_AUTH',
      token: appState.token,
      user: appState.user,
      tab: tabObj.tab,
      focusDeviceId: extra.focusDeviceId || '',
    },
    '*',
  )
}

function openTab(key, extra = {}) {
  const def = ALL_ITEMS.find((i) => i.key === key)
  if (!def) return
  if (!hasPerm(def.perm)) {
    showToast(`当前角色无权访问「${def.label}」`, 'warning')
    return
  }

  let existing = appState.openTabs.find((t) => t.key === key)
  if (!existing) {
    const iframe = document.createElement('iframe')
    iframe.className = 'micro-frame'
    iframe.name = `frame-${def.app}-${def.tab}`
    iframe.title = def.label
    iframe.dataset.app = def.app
    iframe.dataset.tabKey = def.key
    iframe.src = getMicroUrl(def.app, def.tab, extra)
    el('iframe-stage').appendChild(iframe)
    existing = { ...def, iframeEl: iframe, pendingExtra: extra }
    appState.openTabs.push(existing)
  } else if (extra.focusDeviceId) {
    existing.iframeEl.contentWindow?.postMessage(
      { type: 'STARSHIELD_FOCUS_DEVICE', deviceId: extra.focusDeviceId },
      '*',
    )
  }
  activateTab(key)
}

function activateTab(key) {
  appState.activeTabKey = key
  for (const t of appState.openTabs) {
    t.iframeEl.classList.toggle('active', t.key === key)
  }
  renderSidebar()
  renderTabBar()
}

function closeTab(key) {
  const idx = appState.openTabs.findIndex((t) => t.key === key)
  if (idx === -1) return
  const [removed] = appState.openTabs.splice(idx, 1)
  removed.iframeEl.remove()
  if (appState.activeTabKey === key) {
    const next = appState.openTabs[Math.max(0, idx - 1)]
    if (next) activateTab(next.key)
  } else {
    renderTabBar()
  }
}

function refreshActiveTab() {
  const current = appState.openTabs.find((t) => t.key === appState.activeTabKey)
  if (!current) return
  current.iframeEl.src = getMicroUrl(current.app, current.tab)
}

function closeOtherTabs() {
  const keep = appState.openTabs.find((t) => t.key === appState.activeTabKey)
  if (!keep) return
  for (const t of appState.openTabs) {
    if (t.key !== keep.key) t.iframeEl.remove()
  }
  appState.openTabs = [keep]
  renderTabBar()
}

function updateUnreadBadge(count, pulse = false) {
  appState.unreadAlarms = Math.max(0, Number(count) || 0)
  const badge = el('alarm-unread-badge')
  badge.textContent = String(appState.unreadAlarms)
  if (pulse) {
    badge.classList.remove('pulse')
    void badge.offsetWidth
    badge.classList.add('pulse')
  }
}

function renderReminders(autoOpenModal = false) {
  const list = appState.reminders || []
  el('reminder-count-badge').textContent = String(list.length)
  const banner = el('expiry-banner')
  if (!list.length) {
    banner.classList.add('hidden')
    return
  }
  el('expiry-banner-text').textContent = `⚠ 权限与授权到期预警：当前共有 ${list.length} 项即将到期（${list[0].title}），请及时处理。`
  banner.classList.remove('hidden')

  const modalList = el('expiry-modal-list')
  modalList.innerHTML = list
    .map(
      (r) => `
      <div style="border:1px solid ${r.severity === 'critical' ? '#fca5a5' : '#fde68a'};background:${
        r.severity === 'critical' ? '#fef2f2' : '#fffbeb'
      };border-radius:8px;padding:10px 12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <strong>${escapeHtml(r.title)}</strong>
          <span class="badge ${r.severity === 'critical' ? 'badge-danger' : 'badge-warning'}">到期日: ${escapeHtml(r.expireAt)}</span>
        </div>
        <div style="font-size:12px;color:#475569;">${escapeHtml(r.detail)}</div>
      </div>`,
    )
    .join('')

  const dismissKey = `starshield_expiry_dismissed_${appState.user?.username || 'anon'}`
  if (autoOpenModal && !sessionStorage.getItem(dismissKey)) {
    setTimeout(() => {
      if (appState.token && appState.reminders.length) {
        el('expiry-modal-backdrop').classList.remove('hidden')
      }
    }, 600)
  }
}

function showAlarmPushCard(alarm) {
  const stack = el('alarm-push-stack')
  const card = document.createElement('div')
  card.className = `alarm-push-card ${alarm.level}`
  card.dataset.alarmId = alarm.id
  const levelLabel = alarm.level === 'critical' ? '高危告警' : alarm.level === 'warning' ? '中危告警' : '一般提醒'
  card.innerHTML = `
    <div class="alarm-push-head">
      <span class="alarm-push-title">【${levelLabel}】${escapeHtml(alarm.type)}</span>
      <button type="button" class="btn btn-sm btn-ghost js-ignore" aria-label="忽略告警提醒">×</button>
    </div>
    <div class="alarm-push-body">
      <div><strong>设备：</strong>${escapeHtml(alarm.deviceName)}</div>
      <div>${escapeHtml(alarm.message)}</div>
    </div>
    <div class="alarm-push-actions">
      <button type="button" class="btn btn-sm js-locate">定位地图</button>
      <button type="button" class="btn btn-sm btn-danger js-handle">立即处置</button>
    </div>
  `
  card.querySelector('.js-ignore').addEventListener('click', () => card.remove())
  card.querySelector('.js-locate').addEventListener('click', () => {
    card.remove()
    openTab('map:gis', { focusDeviceId: alarm.deviceId })
  })
  card.querySelector('.js-handle').addEventListener('click', async () => {
    try {
      await api(`/api/alarms/${alarm.id}/handle`, { method: 'POST', body: { note: '门户推送卡片快速处置' } })
      card.remove()
      updateUnreadBadge(appState.unreadAlarms - 1)
      showToast(`已处置告警：${alarm.type}`, 'success')
    } catch (err) {
      showToast(err.message, 'error')
    }
  })
  stack.prepend(card)
  while (stack.children.length > 3) {
    stack.lastElementChild.remove()
  }
  setTimeout(() => card.remove(), 12000)

  if (alarm.level === 'critical' && appState.config?.criticalPopupEnabled && !appState.criticalMuted) {
    appState.lastCriticalAlarm = alarm
    el('critical-float-title').textContent = `🚨 高危实时告警 · ${alarm.type}`
    el('critical-float-body').textContent = `${alarm.deviceName}：${alarm.message}（${alarm.createdAt}）`
    el('critical-float').classList.remove('hidden')
  }
}

function connectAlarmStream() {
  if (appState.eventSource) {
    appState.eventSource.close()
    appState.eventSource = null
  }
  const es = new EventSource(`/api/alarms/stream?token=${encodeURIComponent(appState.token)}`)
  es.addEventListener('alarm', (ev) => {
    try {
      const alarm = JSON.parse(ev.data)
      updateUnreadBadge(appState.unreadAlarms + 1, true)
      showAlarmPushCard(alarm)
      // Broadcast to open alarm center tab if mounted
      for (const t of appState.openTabs) {
        if (t.app === 'config') {
          t.iframeEl.contentWindow?.postMessage({ type: 'STARSHIELD_ALARM_PUSH', alarm }, '*')
        }
      }
    } catch {
      // ignore malformed event
    }
  })
  es.addEventListener('config-updated', (ev) => {
    try {
      appState.config = JSON.parse(ev.data)
      el('shell-platform-name').textContent = appState.config.platformName || '星盾安防综合管理平台'
      refreshMeMeta()
    } catch {
      // ignore
    }
  })
  es.addEventListener('alarm-handled', () => {
    refreshMeMeta()
  })
  appState.eventSource = es
}

async function refreshMeMeta() {
  if (!appState.token) return
  try {
    const data = await api('/api/auth/me')
    if (data.user) appState.user = data.user
    appState.reminders = data.reminders || []
    appState.config = data.config || appState.config
    updateUnreadBadge(data.unreadAlarms)
    renderReminders(false)
  } catch {
    // ignore transient poll error
  }
}

function startHeartbeat() {
  if (appState.heartbeatTimer) clearInterval(appState.heartbeatTimer)
  appState.heartbeatTimer = setInterval(async () => {
    if (!appState.token) return
    try {
      const hb = await api('/api/heartbeat')
      updateUnreadBadge(hb.unreadAlarms)
    } catch (err) {
      if (err.status === 401) {
        handleLogout(false)
      }
    }
  }, 15000)
}

function enterPortal(data) {
  appState.token = data.token || appState.token
  appState.user = data.user
  appState.config = data.config
  appState.reminders = data.reminders || []
  sessionStorage.setItem('starshield_token', appState.token)

  el('login-view').classList.add('hidden')
  el('portal-view').classList.remove('hidden')
  el('shell-platform-name').textContent = appState.config?.platformName || '星盾安防综合管理平台'
  el('arch-mode-badge').textContent = useSameOrigin
    ? '微前端同源 iframe (/micro/*)'
    : `微前端多端口 iframe (${runtime.ports.shell}-${runtime.ports.config})`
  el('user-display-name').textContent = appState.user.displayName || appState.user.username
  el('user-role-label').textContent = `${(appState.user.roleNames || []).join(' / ')} · ${appState.user.orgName || ''}`
  updateUnreadBadge(data.unreadAlarms || 0)

  // Clear old tabs/iframes
  el('iframe-stage').innerHTML = ''
  appState.openTabs = []
  appState.activeTabKey = ''

  renderSidebar()
  const firstMenu = ALL_ITEMS.find((i) => hasPerm(i.perm))
  if (firstMenu) openTab(firstMenu.key)

  renderReminders(true)
  connectAlarmStream()
  startHeartbeat()
}

async function handleLogout(callApi = true) {
  if (callApi && appState.token) {
    try {
      await api('/api/auth/logout', { method: 'POST' })
    } catch {
      // ignore
    }
  }
  if (appState.eventSource) {
    appState.eventSource.close()
    appState.eventSource = null
  }
  if (appState.heartbeatTimer) {
    clearInterval(appState.heartbeatTimer)
    appState.heartbeatTimer = null
  }
  appState.token = ''
  appState.user = null
  sessionStorage.removeItem('starshield_token')
  el('expiry-modal-backdrop').classList.add('hidden')
  el('critical-float').classList.add('hidden')
  el('alarm-drawer-backdrop').classList.add('hidden')
  el('portal-view').classList.add('hidden')
  el('login-view').classList.remove('hidden')
}

async function openAlarmDrawer() {
  el('alarm-drawer-backdrop').classList.remove('hidden')
  const body = el('alarm-drawer-body')
  body.innerHTML = '<div class="empty-state">加载告警消息中...</div>'
  try {
    const data = await api('/api/alarms')
    updateUnreadBadge(data.unreadCount)
    if (!data.items.length) {
      body.innerHTML = '<div class="empty-state">暂无告警记录</div>'
      return
    }
    body.innerHTML = ''
    for (const a of data.items.slice(0, 20)) {
      const div = document.createElement('div')
      div.className = 'alarm-row-card ' + (a.status === 'unhandled' ? 'unhandled' : '')
      div.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <strong>${escapeHtml(a.type)}</strong>
          <span class="badge ${
            a.level === 'critical' ? 'badge-danger' : a.level === 'warning' ? 'badge-warning' : 'badge-info'
          }">${a.level === 'critical' ? '高危' : a.level === 'warning' ? '中危' : '提示'}</span>
        </div>
        <div style="font-size:12px;color:#475569;margin-bottom:6px;">
          <div>设备：${escapeHtml(a.deviceName)} · ${escapeHtml(a.createdAt)}</div>
          <div>${escapeHtml(a.message)}</div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span class="badge ${a.status === 'handled' ? 'badge-success' : 'badge-danger'}">${
            a.status === 'handled' ? '已处置' : '待处置'
          }</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-sm js-map">地图定位</button>
            ${
              a.status === 'unhandled' && hasPerm('alarm:handle')
                ? '<button type="button" class="btn btn-sm btn-primary js-ack">确认处置</button>'
                : ''
            }
          </div>
        </div>
      `
      div.querySelector('.js-map').addEventListener('click', () => {
        el('alarm-drawer-backdrop').classList.add('hidden')
        openTab('map:gis', { focusDeviceId: a.deviceId })
      })
      const ackBtn = div.querySelector('.js-ack')
      if (ackBtn) {
        ackBtn.addEventListener('click', async () => {
          await api(`/api/alarms/${a.id}/handle`, { method: 'POST', body: { note: '顶部抽屉快速处置' } })
          showToast('告警已标记处置', 'success')
          openAlarmDrawer()
        })
      }
      body.appendChild(div)
    }
  } catch (err) {
    body.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`
  }
}

// Micro-frontend message bus
window.addEventListener('message', (event) => {
  const msg = event.data
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'STARSHIELD_READY') {
    const matched = appState.openTabs.find((t) => t.iframeEl.contentWindow === event.source)
    if (matched) {
      postAuthToFrame(matched.iframeEl, matched, matched.pendingExtra || {})
      matched.pendingExtra = {}
    }
  } else if (msg.type === 'STARSHIELD_NAVIGATE') {
    const key = `${msg.targetApp}:${msg.targetTab}`
    openTab(key, msg.extra || {})
  } else if (msg.type === 'STARSHIELD_TOKEN_EXPIRED') {
    showToast('会话已失效，请重新登录', 'warning')
    handleLogout(false)
  } else if (msg.type === 'STARSHIELD_REFRESH_META') {
    refreshMeMeta()
  }
})

// Event bindings
const savedUser = localStorage.getItem('starshield_saved_username')
if (savedUser) el('username').value = savedUser

el('login-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const errBox = el('login-error')
  errBox.classList.add('hidden')
  const username = el('username').value.trim()
  const password = el('password').value
  if (el('remember-user').checked) localStorage.setItem('starshield_saved_username', username)
  else localStorage.removeItem('starshield_saved_username')

  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    })
    enterPortal(data)
  } catch (err) {
    errBox.textContent = err.message
    errBox.classList.remove('hidden')
  }
})

el('btn-logout').addEventListener('click', () => handleLogout(true))
el('btn-refresh-tab').addEventListener('click', refreshActiveTab)
el('btn-close-others').addEventListener('click', closeOtherTabs)
el('btn-open-alarms').addEventListener('click', openAlarmDrawer)
el('btn-drawer-close').addEventListener('click', () => el('alarm-drawer-backdrop').classList.add('hidden'))
el('btn-drawer-goto-center').addEventListener('click', () => {
  el('alarm-drawer-backdrop').classList.add('hidden')
  openTab('config:alarms')
})
el('btn-open-reminders').addEventListener('click', () => {
  if (!appState.reminders.length) {
    showToast('当前暂无即将到期的授权或权限', 'success')
    return
  }
  el('expiry-modal-backdrop').classList.remove('hidden')
})
el('btn-banner-detail').addEventListener('click', () => el('expiry-modal-backdrop').classList.remove('hidden'))
el('btn-banner-close').addEventListener('click', () => el('expiry-banner').classList.add('hidden'))
el('btn-expiry-modal-x').addEventListener('click', () => el('expiry-modal-backdrop').classList.add('hidden'))
el('btn-expiry-dismiss').addEventListener('click', () => {
  sessionStorage.setItem(`starshield_expiry_dismissed_${appState.user?.username || 'anon'}`, '1')
  el('expiry-modal-backdrop').classList.add('hidden')
})
el('btn-expiry-goto').addEventListener('click', () => {
  el('expiry-modal-backdrop').classList.add('hidden')
  if (hasPerm('config:view')) openTab('config:system-config')
  else openTab('device:access-groups')
})

el('btn-trigger-alarm').addEventListener('click', async () => {
  try {
    await api('/api/alarms/trigger', { method: 'POST', body: {} })
  } catch (err) {
    showToast(err.message, 'error')
  }
})

el('btn-critical-close').addEventListener('click', () => el('critical-float').classList.add('hidden'))
el('btn-critical-mute').addEventListener('click', () => {
  appState.criticalMuted = true
  el('critical-float').classList.add('hidden')
  showToast('已静音本次会话的高危强弹窗提醒', 'info')
})
el('btn-critical-map').addEventListener('click', () => {
  el('critical-float').classList.add('hidden')
  if (appState.lastCriticalAlarm) {
    openTab('map:gis', { focusDeviceId: appState.lastCriticalAlarm.deviceId })
  }
})
el('btn-critical-handle').addEventListener('click', async () => {
  if (!appState.lastCriticalAlarm) return
  try {
    await api(`/api/alarms/${appState.lastCriticalAlarm.id}/handle`, {
      method: 'POST',
      body: { note: '高危弹窗立即确认处置' },
    })
    el('critical-float').classList.add('hidden')
    updateUnreadBadge(appState.unreadAlarms - 1)
    showToast('高危告警已确认处置', 'success')
  } catch (err) {
    showToast(err.message, 'error')
  }
})

// Auto-restore session on reload
if (appState.token) {
  api('/api/auth/me')
    .then((res) => {
      if (res.user) enterPortal({ ...res, token: appState.token })
      else handleLogout(false)
    })
    .catch(() => handleLogout(false))
}
