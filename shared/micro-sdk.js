export function getRuntimeConfig() {
  return (
    window.__STARSHIELD_CONFIG__ || {
      apiBase: 'http://127.0.0.1:4400',
      apps: {
        shell: 'http://127.0.0.1:4400',
        iam: 'http://127.0.0.1:4401',
        device: 'http://127.0.0.1:4402',
        map: 'http://127.0.0.1:4403',
        config: 'http://127.0.0.1:4404',
      },
    }
  )
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

let toastContainer = null
export function showToast(message, type = 'info', duration = 3200) {
  if (!toastContainer) {
    toastContainer = document.createElement('div')
    toastContainer.className = 'toast-stack'
    document.body.appendChild(toastContainer)
  }
  const el = document.createElement('div')
  el.className = `toast toast-${type}`
  el.innerHTML = `<span>${escapeHtml(message)}</span>`
  toastContainer.appendChild(el)
  setTimeout(() => el.remove(), duration)
}

export function createMicroBridge(appName, onInit, onMessage) {
  const state = {
    token: '',
    user: null,
    tab: new URLSearchParams(window.location.search).get('tab') || '',
    focusDeviceId: new URLSearchParams(window.location.search).get('focusDeviceId') || '',
    ready: false,
  }

  // Fallback if opened standalone (debug) or same-origin storage
  try {
    const saved = sessionStorage.getItem('starshield_token')
    if (saved) state.token = saved
  } catch {
    // cross-origin iframe isolation may restrict storage
  }

  async function api(path, options = {}) {
    const cfg = getRuntimeConfig()
    const headers = {
      ...(options.headers || {}),
    }
    if (state.token) {
      headers.Authorization = `Bearer ${state.token}`
    }
    if (options.body && !(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
    }
    const res = await fetch(`${cfg.apiBase}${path}`, {
      ...options,
      headers,
      body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      if (res.status === 401 && window.parent !== window) {
        window.parent.postMessage({ type: 'STARSHIELD_TOKEN_EXPIRED', app: appName }, '*')
      }
      const err = new Error(data.error || `请求失败 (${res.status})`)
      err.status = res.status
      err.data = data
      throw err
    }
    return data
  }

  function hasPerm(perm) {
    return Boolean(state.user && Array.isArray(state.user.permissions) && state.user.permissions.includes(perm))
  }

  function navigateShell(targetApp, targetTab, extra = {}) {
    if (window.parent !== window) {
      window.parent.postMessage(
        {
          type: 'STARSHIELD_NAVIGATE',
          app: appName,
          targetApp,
          targetTab,
          extra,
        },
        '*',
      )
    }
  }

  function notifyShell(eventType, payload = {}) {
    if (window.parent !== window) {
      window.parent.postMessage({ type: eventType, app: appName, payload }, '*')
    }
  }

  window.addEventListener('message', (event) => {
    const msg = event.data
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'STARSHIELD_AUTH') {
      state.token = msg.token || ''
      state.user = msg.user || null
      if (msg.tab) state.tab = msg.tab
      if (msg.focusDeviceId) state.focusDeviceId = msg.focusDeviceId
      if (!state.ready) {
        state.ready = true
        onInit(state)
      } else if (onMessage) {
        onMessage(msg, state)
      }
    } else if (onMessage) {
      onMessage(msg, state)
    }
  })

  if (window.parent !== window) {
    window.parent.postMessage({ type: 'STARSHIELD_READY', app: appName, tab: state.tab }, '*')
  } else {
    // Standalone fallback
    const urlToken = new URLSearchParams(window.location.search).get('token')
    if (urlToken) state.token = urlToken
    if (state.token) {
      api('/api/auth/me')
        .then((res) => {
          state.user = res.user
          state.ready = true
          onInit(state)
        })
        .catch(() => {
          document.body.innerHTML = '<div class="page-wrap"><div class="error-banner">请通过星盾门户主框架访问此微应用。</div></div>'
        })
    } else {
      document.body.innerHTML = '<div class="page-wrap"><div class="error-banner">未检测到门户会话，请先在主框架登录。</div></div>'
    }
  }

  return {
    state,
    api,
    hasPerm,
    navigateShell,
    notifyShell,
    showToast,
  }
}
