import { createMicroBridge, escapeHtml, getRuntimeConfig, showToast } from '/shared/micro-sdk.js'

const local = {
  floor: 'campus',
  floors: [],
  accessDevices: [],
  videoDevices: [],
  activeAlarms: [],
  showAccess: true,
  showVideo: true,
  onlyAbnormal: false,
  zoom: 1,
  selected: null, // { kind: 'access'|'video', id }
}

const root = document.getElementById('app')
const modalRoot = document.getElementById('modal-root')

const bridge = createMicroBridge(
  'map',
  async (state) => {
    await loadAllMapData()
    if (state.focusDeviceId) {
      focusDeviceById(state.focusDeviceId)
    }
    renderMapPage()
  },
  async (msg) => {
    if (msg.type === 'STARSHIELD_FOCUS_DEVICE' && msg.deviceId) {
      await loadAllMapData()
      focusDeviceById(msg.deviceId)
      renderMapPage()
    }
  },
)

async function loadAllMapData() {
  const data = await bridge.api('/api/map/overview?floor=all')
  local.floors = data.floors || []
  local.accessDevices = data.accessDevices || []
  local.videoDevices = data.videoDevices || []
  local.activeAlarms = data.activeAlarms || []
}

function focusDeviceById(deviceId) {
  const ac = local.accessDevices.find((d) => d.id === deviceId)
  if (ac) {
    local.floor = ac.floor || 'campus'
    local.selected = { kind: 'access', id: ac.id }
    return
  }
  const cam = local.videoDevices.find((v) => v.id === deviceId)
  if (cam) {
    local.floor = cam.floor || 'campus'
    local.selected = { kind: 'video', id: cam.id }
  }
}

function getSelectedEntity() {
  if (!local.selected) return null
  if (local.selected.kind === 'access') {
    const dev = local.accessDevices.find((d) => d.id === local.selected.id)
    return dev ? { kind: 'access', data: dev } : null
  }
  const cam = local.videoDevices.find((v) => v.id === local.selected.id)
  return cam ? { kind: 'video', data: cam } : null
}

function floorBackgroundSvg(floor) {
  if (floor === 'floor-a1') {
    return `
      <rect x="70" y="60" width="720" height="380" rx="10" fill="#1e293b" stroke="#334155" stroke-width="2" />
      <rect x="100" y="90" width="260" height="170" fill="#0f2942" stroke="#38bdf8" stroke-width="1.5" />
      <text x="115" y="116" fill="#7dd3fc" font-size="13" font-weight="600">A栋1F智能实验室</text>
      <rect x="440" y="90" width="320" height="170" fill="#172554" stroke="#60a5fa" stroke-width="1.5" />
      <text x="455" y="116" fill="#93c5fd" font-size="13" font-weight="600">A栋3F算法研发区通道映射</text>
      <rect x="100" y="290" width="660" height="120" fill="#111827" stroke="#475569" stroke-dasharray="6 4" />
      <text x="115" y="320" fill="#94a3b8" font-size="12">公共走廊 / 电梯厅 / 消防安全通道</text>
    `
  }
  if (floor === 'floor-b2') {
    return `
      <rect x="90" y="65" width="680" height="370" rx="10" fill="#1e293b" stroke="#334155" stroke-width="2" />
      <rect x="130" y="100" width="380" height="260" fill="#1f1636" stroke="#a78bfa" stroke-width="1.5" />
      <text x="148" y="128" fill="#c4b5fd" font-size="13" font-weight="600">B栋2F核心机房冷通道（高敏防尾随区）</text>
      <rect x="540" y="100" width="190" height="260" fill="#0f172a" stroke="#475569" />
      <text x="556" y="128" fill="#94a3b8" font-size="12">UPS 配电室与值守间</text>
    `
  }
  return `
    <rect x="40" y="40" width="780" height="420" rx="12" fill="#111c33" stroke="#334155" stroke-width="2" />
    <rect x="150" y="110" width="220" height="165" rx="8" fill="#1e3a5f" stroke="#38bdf8" stroke-width="1.5" />
    <text x="168" y="140" fill="#bae6fd" font-size="14" font-weight="700">A栋研发楼</text>
    <rect x="560" y="95" width="215" height="150" rx="8" fill="#2e1f47" stroke="#c084fc" stroke-width="1.5" />
    <text x="578" y="125" fill="#e9d5ff" font-size="14" font-weight="700">独立研发研究院</text>
    <rect x="360" y="340" width="220" height="90" rx="8" fill="#16352f" stroke="#34d399" stroke-width="1.5" />
    <text x="382" y="372" fill="#a7f3d0" font-size="13" font-weight="700">园区南主大门 / 门岗</text>
    <path d="M 40 310 L 820 310" stroke="#334155" stroke-width="10" stroke-dasharray="12 8" />
    <text x="60" y="300" fill="#64748b" font-size="11">园区主干道</text>
  `
}

function pinColor(status, doorMode, hasAlarm) {
  if (hasAlarm) return '#ef4444'
  if (status !== 'online') return '#94a3b8'
  if (doorMode === 'locked') return '#f59e0b'
  if (doorMode === 'always_open') return '#38bdf8'
  return '#10b981'
}

function renderMapPage() {
  const alarmDeviceSet = new Set(local.activeAlarms.map((a) => a.deviceId))
  const accessOnFloor = local.accessDevices.filter((d) => {
    if (d.floor !== local.floor) return false
    if (!local.showAccess) return false
    if (local.onlyAbnormal && d.status === 'online' && !alarmDeviceSet.has(d.id) && d.doorMode === 'normal') return false
    return true
  })
  const videoOnFloor = local.videoDevices.filter((v) => {
    if (v.floor !== local.floor) return false
    if (!local.showVideo) return false
    if (local.onlyAbnormal && v.status === 'online' && !alarmDeviceSet.has(v.id)) return false
    return true
  })

  const selected = getSelectedEntity()
  const selectedAlarms = selected ? local.activeAlarms.filter((a) => a.deviceId === selected.data.id) : []
  const canControl = bridge.hasPerm('access:control')
  const canEditMap = bridge.hasPerm('map:edit')
  const canPreview = bridge.hasPerm('video:preview')

  const pinsSvg = [
    ...accessOnFloor.map((d) => {
      const hasAlarm = alarmDeviceSet.has(d.id)
      const isSel = selected?.kind === 'access' && selected.data.id === d.id
      const color = pinColor(d.status, d.doorMode, hasAlarm)
      return `
        <g class="map-pin" data-kind="access" data-id="${escapeHtml(d.id)}" tabindex="0" role="button" aria-label="门禁点位 ${escapeHtml(d.name)}">
          ${hasAlarm ? `<circle class="pin-alarm-ring" cx="${d.x}" cy="${d.y}" r="20" />` : ''}
          <rect x="${d.x - 13}" y="${d.y - 13}" width="26" height="26" rx="6" fill="${color}" stroke="${
        isSel ? '#ffffff' : '#0f172a'
      }" stroke-width="${isSel ? 3 : 1.5}" />
          <text x="${d.x}" y="${d.y + 4}" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">门</text>
          <text class="map-pin-label" x="${d.x}" y="${d.y + 27}" text-anchor="middle">${escapeHtml(d.name)}</text>
        </g>`
    }),
    ...videoOnFloor.map((v) => {
      const hasAlarm = alarmDeviceSet.has(v.id)
      const isSel = selected?.kind === 'video' && selected.data.id === v.id
      const color = pinColor(v.status, 'normal', hasAlarm)
      return `
        <g class="map-pin" data-kind="video" data-id="${escapeHtml(v.id)}" tabindex="0" role="button" aria-label="视频点位 ${escapeHtml(v.name)}">
          ${hasAlarm ? `<circle class="pin-alarm-ring" cx="${v.x}" cy="${v.y}" r="19" />` : ''}
          <circle cx="${v.x}" cy="${v.y}" r="13" fill="${color}" stroke="${isSel ? '#ffffff' : '#0f172a'}" stroke-width="${
        isSel ? 3 : 1.5
      }" />
          <text x="${v.x}" y="${v.y + 4}" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">视</text>
          <text class="map-pin-label" x="${v.x}" y="${v.y + 27}" text-anchor="middle">${escapeHtml(v.name)}</text>
        </g>`
    }),
  ].join('')

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">园区电子地图指挥中心</h1>
        <p class="page-subtitle">微应用 map (:4403) · 楼层平面图设备标注、门禁远程联动与嵌套视频预览</p>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" id="btn-map-refresh" class="btn">刷新地图数据</button>
      </div>
    </div>

    <div class="sub-tabs" role="tablist">
      ${local.floors
        .map(
          (f) =>
            `<button type="button" class="sub-tab ${local.floor === f.id ? 'active' : ''}" data-floor="${escapeHtml(f.id)}">${escapeHtml(
              f.name,
            )}</button>`,
        )
        .join('')}
    </div>

    <div class="map-grid">
      <section class="card">
        <div class="card-body">
          <div class="toolbar">
            <label class="checkbox-item"><input id="chk-access" type="checkbox" ${local.showAccess ? 'checked' : ''} /> 门禁点位 (${accessOnFloor.length})</label>
            <label class="checkbox-item"><input id="chk-video" type="checkbox" ${local.showVideo ? 'checked' : ''} /> 视频点位 (${videoOnFloor.length})</label>
            <label class="checkbox-item"><input id="chk-abnormal" type="checkbox" ${local.onlyAbnormal ? 'checked' : ''} /> 仅异常/告警</label>
            <div class="toolbar-spacer"></div>
            <button type="button" id="btn-zoom-out" class="btn btn-sm">-</button>
            <span style="font-size:12px;min-width:42px;text-align:center;">${Math.round(local.zoom * 100)}%</span>
            <button type="button" id="btn-zoom-in" class="btn btn-sm">+</button>
            <button type="button" id="btn-zoom-reset" class="btn btn-sm">重置</button>
          </div>

          <div class="map-canvas-wrap">
            <svg id="gis-svg" class="map-svg" viewBox="0 0 860 500" style="transform:scale(${local.zoom});">
              <defs>
                <pattern id="grid" width="30" height="30" patternUnits="userSpaceOnUse">
                  <path d="M 30 0 L 0 0 0 30" fill="none" stroke="rgba(148,163,184,0.12)" stroke-width="1" />
                </pattern>
              </defs>
              <rect width="860" height="500" fill="url(#grid)" />
              ${floorBackgroundSvg(local.floor)}
              ${pinsSvg}
            </svg>
          </div>

          <div class="legend-bar">
            <span><i class="legend-dot" style="background:#10b981;"></i>在线正常</span>
            <span><i class="legend-dot" style="background:#ef4444;"></i>告警触发</span>
            <span><i class="legend-dot" style="background:#f59e0b;"></i>门禁锁死</span>
            <span><i class="legend-dot" style="background:#94a3b8;"></i>设备离线</span>
          </div>
        </div>
      </section>

      <aside class="card">
        <div class="card-header"><strong>点位设备详情与联动控制</strong></div>
        <div class="card-body">
          ${
            selected
              ? `
              <div style="margin-bottom:10px;">
                <span class="badge ${selected.kind === 'access' ? 'badge-info' : 'badge-success'}">${
                  selected.kind === 'access' ? '门禁设备' : '视频摄像机'
                }</span>
                <span class="badge ${selected.data.status === 'online' ? 'badge-success' : 'badge-danger'}" id="map-selected-status">${
                  selected.data.status === 'online' ? '在线' : '离线'
                }</span>
              </div>
              <h3 style="margin:0 0 6px;font-size:15px;" id="map-selected-name">${escapeHtml(selected.data.name)}</h3>
              <div style="font-size:12px;color:var(--text-secondary);display:flex;flex-direction:column;gap:4px;margin-bottom:12px;">
                <div>编号：<code>${escapeHtml(selected.data.code)}</code></div>
                <div>IP 地址：<code>${escapeHtml(selected.data.ip)}</code></div>
                <div>坐标：(${selected.data.x}, ${selected.data.y})</div>
                ${
                  selected.kind === 'access'
                    ? `<div>门禁模式：<strong>${escapeHtml(selected.data.doorMode)}</strong></div>
                       <div>安装位置：${escapeHtml(selected.data.location)}</div>`
                    : `<div>协议/分辨率：${escapeHtml(selected.data.protocol)} · ${escapeHtml(selected.data.resolution)}</div>
                       <div>录像状态：${selected.data.recording ? '录像中' : '已停止'}</div>`
                }
              </div>

              ${
                selectedAlarms.length
                  ? `<div class="error-banner" style="font-size:12px;">
                      <strong>存在 ${selectedAlarms.length} 条未处置告警：</strong><br />
                      ${escapeHtml(selectedAlarms[0].type)} - ${escapeHtml(selectedAlarms[0].message)}
                    </div>`
                  : ''
              }

              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;">
                ${
                  selected.kind === 'access' && canControl
                    ? `<button type="button" id="btn-map-open-door" class="btn btn-sm btn-primary">远程开门</button>`
                    : ''
                }
                ${
                  canPreview && (selected.kind === 'video' || selected.data.linkedCameraId)
                    ? `<button type="button" id="btn-map-preview" class="btn btn-sm btn-success">查看实时画面</button>`
                    : ''
                }
              </div>

              ${
                canEditMap
                  ? `<form id="pin-coord-form" style="border-top:1px solid var(--border);padding-top:12px;">
                      <div style="font-weight:600;margin-bottom:8px;font-size:12.5px;">点位坐标标定</div>
                      <div class="form-grid" style="margin-bottom:10px;">
                        <div class="form-field"><label>X 坐标</label><input name="x" type="number" class="input" value="${selected.data.x}" min="40" max="820" /></div>
                        <div class="form-field"><label>Y 坐标</label><input name="y" type="number" class="input" value="${selected.data.y}" min="40" max="460" /></div>
                      </div>
                      <button type="submit" class="btn btn-sm">保存点位坐标</button>
                    </form>`
                  : ''
              }
            `
              : '<div class="empty-state">请点击左侧地图上的门禁或视频点位查看详情并执行控制</div>'
          }
        </div>
      </aside>
    </div>
  `

  root.querySelectorAll('[data-floor]').forEach((btn) => {
    btn.addEventListener('click', () => {
      local.floor = btn.dataset.floor
      renderMapPage()
    })
  })
  root.querySelector('#chk-access').addEventListener('change', (e) => {
    local.showAccess = e.target.checked
    renderMapPage()
  })
  root.querySelector('#chk-video').addEventListener('change', (e) => {
    local.showVideo = e.target.checked
    renderMapPage()
  })
  root.querySelector('#chk-abnormal').addEventListener('change', (e) => {
    local.onlyAbnormal = e.target.checked
    renderMapPage()
  })
  root.querySelector('#btn-zoom-in').addEventListener('click', () => {
    local.zoom = Math.min(1.6, +(local.zoom + 0.15).toFixed(2))
    renderMapPage()
  })
  root.querySelector('#btn-zoom-out').addEventListener('click', () => {
    local.zoom = Math.max(0.7, +(local.zoom - 0.15).toFixed(2))
    renderMapPage()
  })
  root.querySelector('#btn-zoom-reset').addEventListener('click', () => {
    local.zoom = 1
    renderMapPage()
  })
  root.querySelector('#btn-map-refresh').addEventListener('click', async () => {
    await loadAllMapData()
    renderMapPage()
    showToast('地图点位数据已刷新', 'success')
  })

  root.querySelectorAll('.map-pin').forEach((g) => {
    g.addEventListener('click', () => {
      local.selected = { kind: g.dataset.kind, id: g.dataset.id }
      renderMapPage()
    })
  })

  root.querySelector('#btn-map-open-door')?.addEventListener('click', async () => {
    if (!selected || selected.kind !== 'access') return
    try {
      const res = await bridge.api(`/api/access-devices/${selected.data.id}/open`, { method: 'POST', body: {} })
      showToast(res.message || '远程开门成功', 'success')
    } catch (err) {
      showToast(err.message, 'error')
    }
  })

  root.querySelector('#btn-map-preview')?.addEventListener('click', () => {
    if (!selected) return
    const camId = selected.kind === 'video' ? selected.data.id : selected.data.linkedCameraId
    const cam = local.videoDevices.find((v) => v.id === camId) || {
      id: camId,
      name: selected.data.name + ' 联动画面',
      status: selected.data.status,
      resolution: '1920x1080',
    }
    const cfg = getRuntimeConfig()
    const playerUrl = `${cfg.apps.device}/player.html?cameraId=${encodeURIComponent(cam.id)}&name=${encodeURIComponent(
      cam.name,
    )}&status=${encodeURIComponent(cam.status)}&resolution=${encodeURIComponent(cam.resolution)}&token=${encodeURIComponent(
      bridge.state.token,
    )}`
    modalRoot.innerHTML = `
      <div class="modal-backdrop" role="dialog" aria-modal="true">
        <div class="modal modal-lg">
          <div class="modal-header">
            <h3 class="modal-title">地图联动实时画面 · ${escapeHtml(cam.name)}（跨微应用嵌套 iframe）</h3>
            <button type="button" class="btn btn-sm btn-ghost js-close">×</button>
          </div>
          <div class="modal-body">
            <iframe id="map-nested-player" title="地图联动视频播放器" src="${escapeHtml(
              playerUrl,
            )}" style="width:100%;height:390px;border:1px solid var(--border);border-radius:8px;background:#020617;"></iframe>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn js-close">关闭预览</button>
          </div>
        </div>
      </div>
    `
    modalRoot.querySelectorAll('.js-close').forEach((b) =>
      b.addEventListener('click', () => {
        modalRoot.innerHTML = ''
      }),
    )
  })

  root.querySelector('#pin-coord-form')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (!selected) return
    const fd = new FormData(e.currentTarget)
    try {
      await bridge.api('/api/map/pin', {
        method: 'PUT',
        body: {
          kind: selected.kind,
          id: selected.data.id,
          x: Number(fd.get('x')),
          y: Number(fd.get('y')),
          floor: local.floor,
        },
      })
      showToast('点位坐标已更新并保存', 'success')
      await loadAllMapData()
      renderMapPage()
    } catch (err) {
      showToast(err.message, 'error')
    }
  })
}
