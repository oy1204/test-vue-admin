import { createMicroBridge, escapeHtml, getRuntimeConfig, showToast } from '/shared/micro-sdk.js'

const FLOOR_LABEL = {
  campus: '园区总览',
  'floor-a1': 'A栋研发楼1F',
  'floor-b2': 'B栋数据中心2F',
}

const MODE_LABEL = {
  normal: ['正常受控', 'badge-info'],
  always_open: ['常开模式', 'badge-warning'],
  locked: ['紧急锁死', 'badge-danger'],
}

const local = {
  tab: 'access',
  orgs: [],
  personnel: [],
  accessDevices: [],
  accessFilter: { keyword: '', status: '', floor: '' },
  accessGroups: [],
  accessLogs: [],
  lastSimResult: null,
  videoDevices: [],
  videoFilter: { keyword: '', status: '' },
}

const root = document.getElementById('app')
const modalRoot = document.getElementById('modal-root')

const bridge = createMicroBridge('device', async (state) => {
  local.tab = state.tab || 'access'
  await refreshCurrentTab()
})

function closeModal() {
  modalRoot.innerHTML = ''
}

function openModal(title, bodyHtml, onSubmit, submitText = '保存', large = false) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal ${large ? 'modal-lg' : ''}">
        <div class="modal-header">
          <h3 class="modal-title">${escapeHtml(title)}</h3>
          <button type="button" class="btn btn-sm btn-ghost js-close" aria-label="关闭">×</button>
        </div>
        ${
          onSubmit
            ? `<form id="modal-form">
                <div class="modal-body">
                  <div id="modal-error" class="error-banner hidden" role="alert"></div>
                  ${bodyHtml}
                </div>
                <div class="modal-footer">
                  <button type="button" class="btn js-close">取消</button>
                  <button type="submit" class="btn btn-primary">${escapeHtml(submitText)}</button>
                </div>
              </form>`
            : `<div class="modal-body">${bodyHtml}</div>
              <div class="modal-footer"><button type="button" class="btn js-close">关闭</button></div>`
        }
      </div>
    </div>
  `
  modalRoot.querySelectorAll('.js-close').forEach((b) => b.addEventListener('click', closeModal))
  if (onSubmit) {
    modalRoot.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault()
      const errEl = modalRoot.querySelector('#modal-error')
      errEl.classList.add('hidden')
      try {
        await onSubmit(new FormData(e.currentTarget), e.currentTarget)
        closeModal()
      } catch (err) {
        errEl.textContent = err.message
        errEl.classList.remove('hidden')
      }
    })
  }
}

function orgOptionsHtml(selectedId = '') {
  return local.orgs
    .map(
      (o) =>
        `<option value="${escapeHtml(o.id)}" ${o.id === selectedId ? 'selected' : ''}>${'— '.repeat(
          Math.max(0, o.level - 1),
        )}${escapeHtml(o.name)}</option>`,
    )
    .join('')
}

async function loadBaseRefs() {
  const [orgRes, perRes] = await Promise.all([
    bridge.api('/api/orgs').catch(() => ({ items: [] })),
    bridge.api('/api/personnel').catch(() => ({ items: [] })),
  ])
  local.orgs = orgRes.items || []
  local.personnel = perRes.items || []
}

async function loadAccessDevices() {
  const qs = new URLSearchParams()
  if (local.accessFilter.keyword) qs.set('keyword', local.accessFilter.keyword)
  if (local.accessFilter.status) qs.set('status', local.accessFilter.status)
  if (local.accessFilter.floor) qs.set('floor', local.accessFilter.floor)
  const data = await bridge.api('/api/access-devices?' + qs.toString())
  local.accessDevices = data.items || []
}

async function loadAccessGroupsAndLogs() {
  const [gRes, lRes, dRes] = await Promise.all([
    bridge.api('/api/access-groups'),
    bridge.api('/api/access/logs'),
    bridge.api('/api/access-devices'),
  ])
  local.accessGroups = gRes.items || []
  local.accessLogs = lRes.items || []
  local.accessDevices = dRes.items || []
}

async function loadVideoDevices() {
  const qs = new URLSearchParams()
  if (local.videoFilter.keyword) qs.set('keyword', local.videoFilter.keyword)
  if (local.videoFilter.status) qs.set('status', local.videoFilter.status)
  const data = await bridge.api('/api/video-devices?' + qs.toString())
  local.videoDevices = data.items || []
}

async function refreshCurrentTab() {
  try {
    await loadBaseRefs()
    if (local.tab === 'access') {
      await loadAccessDevices()
      renderAccessPage()
    } else if (local.tab === 'access-groups') {
      await loadAccessGroupsAndLogs()
      renderAccessGroupsPage()
    } else if (local.tab === 'video') {
      await loadVideoDevices()
      renderVideoPage()
    }
  } catch (err) {
    root.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`
  }
}

// ---------- 1. ACCESS DEVICES ----------
function renderAccessPage() {
  const canEdit = bridge.hasPerm('access:edit')
  const canControl = bridge.hasPerm('access:control')
  const onlineCount = local.accessDevices.filter((d) => d.status === 'online').length
  const lockedCount = local.accessDevices.filter((d) => d.doorMode === 'locked').length

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">门禁设备管理</h1>
        <p class="page-subtitle">微应用 device (:4402) · 管理园区门禁控制器、在线状态、模式切换与远程开门</p>
      </div>
      <div>
        ${canEdit ? '<button type="button" id="btn-add-access" class="btn btn-primary">+ 新增门禁设备</button>' : ''}
      </div>
    </div>

    <div class="stats-grid">
      <div class="stat-card"><div class="stat-label">门禁总数</div><div class="stat-value">${local.accessDevices.length}</div></div>
      <div class="stat-card"><div class="stat-label">在线设备</div><div class="stat-value" style="color:var(--success);">${onlineCount}</div></div>
      <div class="stat-card"><div class="stat-label">离线设备</div><div class="stat-value" style="color:var(--danger);">${
        local.accessDevices.length - onlineCount
      }</div></div>
      <div class="stat-card"><div class="stat-label">紧急锁死</div><div class="stat-value" style="color:var(--warning);">${lockedCount}</div></div>
    </div>

    <section class="card">
      <div class="card-body">
        <div class="toolbar">
          <input id="ac-keyword" class="input" style="width:220px;" placeholder="设备编号 / 名称 / IP / 安装位置" value="${escapeHtml(
            local.accessFilter.keyword,
          )}" />
          <select id="ac-status" class="select" aria-label="设备在线状态">
            <option value="">全部状态</option>
            <option value="online" ${local.accessFilter.status === 'online' ? 'selected' : ''}>在线</option>
            <option value="offline" ${local.accessFilter.status === 'offline' ? 'selected' : ''}>离线</option>
          </select>
          <select id="ac-floor" class="select" aria-label="所在楼层">
            <option value="">全部楼层</option>
            <option value="campus" ${local.accessFilter.floor === 'campus' ? 'selected' : ''}>园区总览</option>
            <option value="floor-a1" ${local.accessFilter.floor === 'floor-a1' ? 'selected' : ''}>A栋研发楼1F</option>
            <option value="floor-b2" ${local.accessFilter.floor === 'floor-b2' ? 'selected' : ''}>B栋数据中心2F</option>
          </select>
          <button type="button" id="btn-ac-search" class="btn btn-primary">查询</button>
          <button type="button" id="btn-ac-reset" class="btn">重置</button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>设备编号</th>
                <th>设备名称</th>
                <th>所属组织</th>
                <th>楼层 / 安装位置</th>
                <th>IP 地址</th>
                <th>在线状态</th>
                <th>门禁模式</th>
                <th>最近开门</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${
                local.accessDevices.length
                  ? local.accessDevices
                      .map((d) => {
                        const [mText, mClass] = MODE_LABEL[d.doorMode] || [d.doorMode, 'badge-neutral']
                        return `
                        <tr data-device-id="${escapeHtml(d.id)}">
                          <td><code>${escapeHtml(d.code)}</code></td>
                          <td><strong>${escapeHtml(d.name)}</strong></td>
                          <td>${escapeHtml(d.orgName)}</td>
                          <td><div>${escapeHtml(FLOOR_LABEL[d.floor] || d.floor)}</div><div style="font-size:11px;color:var(--text-muted);">${escapeHtml(
                            d.location,
                          )}</div></td>
                          <td><code>${escapeHtml(d.ip)}</code></td>
                          <td><span class="badge ${d.status === 'online' ? 'badge-success' : 'badge-danger'}">${
                            d.status === 'online' ? '在线' : '离线'
                          }</span></td>
                          <td><span class="badge ${mClass}">${mText}</span></td>
                          <td style="font-size:12px;color:var(--text-muted);">${escapeHtml(d.lastOpenAt || '-')}</td>
                          <td>
                            <div style="display:flex;flex-wrap:wrap;gap:4px;">
                              ${
                                canControl
                                  ? `<button type="button" class="btn btn-sm btn-primary js-remote-open" data-id="${escapeHtml(d.id)}">远程开门</button>
                                     <button type="button" class="btn btn-sm js-toggle-lock" data-id="${escapeHtml(d.id)}">${
                                       d.doorMode === 'locked' ? '解除锁定' : '锁定'
                                     }</button>`
                                  : ''
                              }
                              <button type="button" class="btn btn-sm js-locate-map" data-id="${escapeHtml(d.id)}">地图定位</button>
                              ${
                                canEdit
                                  ? `<button type="button" class="btn btn-sm js-edit-ac" data-id="${escapeHtml(d.id)}">编辑</button>`
                                  : ''
                              }
                            </div>
                          </td>
                        </tr>`
                      })
                      .join('')
                  : '<tr><td colspan="9" class="empty-state">暂无匹配的门禁设备</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `

  root.querySelector('#btn-ac-search').addEventListener('click', async () => {
    local.accessFilter.keyword = root.querySelector('#ac-keyword').value.trim()
    local.accessFilter.status = root.querySelector('#ac-status').value
    local.accessFilter.floor = root.querySelector('#ac-floor').value
    await loadAccessDevices()
    renderAccessPage()
  })

  root.querySelector('#btn-ac-reset').addEventListener('click', async () => {
    local.accessFilter = { keyword: '', status: '', floor: '' }
    await loadAccessDevices()
    renderAccessPage()
  })

  root.querySelector('#btn-add-access')?.addEventListener('click', () => openAccessDeviceModal(null))

  root.querySelectorAll('.js-remote-open').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await bridge.api(`/api/access-devices/${b.dataset.id}/open`, { method: 'POST', body: {} })
        showToast(res.message || '远程开门成功', 'success')
        await loadAccessDevices()
        renderAccessPage()
      } catch (err) {
        showToast(err.message, 'error')
      }
    })
  })

  root.querySelectorAll('.js-toggle-lock').forEach((b) => {
    b.addEventListener('click', async () => {
      const dev = local.accessDevices.find((x) => x.id === b.dataset.id)
      if (!dev) return
      const nextMode = dev.doorMode === 'locked' ? 'normal' : 'locked'
      await bridge.api(`/api/access-devices/${dev.id}/mode`, { method: 'POST', body: { doorMode: nextMode } })
      showToast(`已切换 ${dev.name} 为${nextMode === 'locked' ? '紧急锁死' : '正常受控'}`, 'success')
      await loadAccessDevices()
      renderAccessPage()
    })
  })

  root.querySelectorAll('.js-locate-map').forEach((b) => {
    b.addEventListener('click', () => bridge.navigateShell('map', 'gis', { focusDeviceId: b.dataset.id }))
  })

  root.querySelectorAll('.js-edit-ac').forEach((b) => {
    b.addEventListener('click', () => {
      const d = local.accessDevices.find((x) => x.id === b.dataset.id)
      if (d) openAccessDeviceModal(d)
    })
  })
}

function openAccessDeviceModal(dev) {
  const isEdit = Boolean(dev)
  openModal(
    isEdit ? `编辑门禁 · ${dev.name}` : '新增门禁设备',
    `<div class="form-grid">
      <div class="form-field"><label>设备编号 *</label><input name="code" class="input" required ${isEdit ? 'disabled' : ''} value="${escapeHtml(
        dev?.code || '',
      )}" placeholder="如 AC-A2-01" /></div>
      <div class="form-field"><label>设备名称 *</label><input name="name" class="input" required value="${escapeHtml(dev?.name || '')}" /></div>
      <div class="form-field"><label>所属组织 *</label><select name="orgId" class="select">${orgOptionsHtml(
        dev?.orgId || local.orgs[0]?.id,
      )}</select></div>
      <div class="form-field"><label>所属楼层</label><select name="floor" class="select">
        <option value="campus" ${dev?.floor === 'campus' ? 'selected' : ''}>园区总览</option>
        <option value="floor-a1" ${dev?.floor === 'floor-a1' ? 'selected' : ''}>A栋研发楼1F</option>
        <option value="floor-b2" ${dev?.floor === 'floor-b2' ? 'selected' : ''}>B栋数据中心2F</option>
      </select></div>
      <div class="form-field"><label>安装位置</label><input name="location" class="input" value="${escapeHtml(dev?.location || '')}" /></div>
      <div class="form-field"><label>IP 地址</label><input name="ip" class="input" value="${escapeHtml(dev?.ip || '10.20.11.150')}" /></div>
      <div class="form-field"><label>在线状态</label><select name="status" class="select">
        <option value="online" ${!dev || dev?.status === 'online' ? 'selected' : ''}>在线</option>
        <option value="offline" ${dev?.status === 'offline' ? 'selected' : ''}>离线</option>
      </select></div>
      <div class="form-field"><label>门禁模式</label><select name="doorMode" class="select">
        <option value="normal" ${!dev || dev?.doorMode === 'normal' ? 'selected' : ''}>正常受控</option>
        <option value="always_open" ${dev?.doorMode === 'always_open' ? 'selected' : ''}>常开模式</option>
        <option value="locked" ${dev?.doorMode === 'locked' ? 'selected' : ''}>紧急锁死</option>
      </select></div>
    </div>`,
    async (fd) => {
      const payload = Object.fromEntries(fd.entries())
      if (isEdit) {
        await bridge.api(`/api/access-devices/${dev.id}`, { method: 'PUT', body: payload })
        showToast('门禁设备已更新', 'success')
      } else {
        await bridge.api('/api/access-devices', { method: 'POST', body: payload })
        showToast('门禁设备创建成功', 'success')
      }
      await loadAccessDevices()
      renderAccessPage()
    },
  )
}

// ---------- 2. ACCESS GROUPS & PASS SIMULATOR ----------
function renderAccessGroupsPage() {
  const canEdit = bridge.hasPerm('access:edit')
  const today = new Date().toISOString().slice(0, 10)

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">门禁权限组与通行验证</h1>
        <p class="page-subtitle">微应用 device (:4402) · 管理门禁权限组生效日期/时段下发，并实时模拟人员刷卡/人脸通行结果</p>
      </div>
      <div>
        ${canEdit ? '<button type="button" id="btn-add-group" class="btn btn-primary">+ 新增权限组</button>' : ''}
      </div>
    </div>

    <section class="card" style="margin-bottom:14px;">
      <div class="card-header"><strong>门禁权限组列表 (${local.accessGroups.length})</strong></div>
      <div class="card-body">
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>权限组名称</th>
                <th>所属组织</th>
                <th>授权门禁</th>
                <th>授权人员</th>
                <th>生效日期区间</th>
                <th>通行时段</th>
                <th>下发状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${local.accessGroups
                .map(
                  (g) => `
                  <tr data-group-id="${escapeHtml(g.id)}">
                    <td><strong>${escapeHtml(g.name)}</strong></td>
                    <td>${escapeHtml(g.orgName)}</td>
                    <td style="font-size:12px;">${escapeHtml((g.deviceNames || []).join('、'))}</td>
                    <td style="font-size:12px;">${escapeHtml((g.personnelNames || []).join('、'))}</td>
                    <td><code>${escapeHtml(g.startDate)} ~ ${escapeHtml(g.endDate)}</code></td>
                    <td><code>${escapeHtml(g.timeWindow)}</code></td>
                    <td><span class="badge ${g.syncStatus === 'synced' ? 'badge-success' : 'badge-warning'}">${
                      g.syncStatus === 'synced' ? '已下发' : '待下发'
                    }</span></td>
                    <td>
                      ${
                        canEdit
                          ? `<div style="display:flex;gap:4px;">
                              <button type="button" class="btn btn-sm btn-success js-sync-grp" data-id="${escapeHtml(g.id)}">下发同步</button>
                              <button type="button" class="btn btn-sm js-edit-grp" data-id="${escapeHtml(g.id)}">编辑</button>
                            </div>`
                          : '<span style="color:var(--text-muted);">只读</span>'
                      }
                    </td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <div style="display:grid;grid-template-columns:1fr 1.25fr;gap:14px;align-items:start;">
      <section class="card">
        <div class="card-header"><strong>模拟通行校验器</strong></div>
        <div class="card-body">
          <form id="sim-form" class="form-grid">
            <div class="form-field full">
              <label for="sim-device">目标门禁设备</label>
              <select id="sim-device" name="deviceId" class="select">
                ${local.accessDevices
                  .map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)} (${escapeHtml(d.code)})</option>`)
                  .join('')}
              </select>
            </div>
            <div class="form-field full">
              <label for="sim-person">模拟通行人员</label>
              <select id="sim-person" name="personnelId" class="select">
                ${local.personnel
                  .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.empNo)} / ${escapeHtml(p.cardNo)})</option>`)
                  .join('')}
              </select>
            </div>
            <div class="form-field">
              <label for="sim-date">通行日期</label>
              <input id="sim-date" name="passDate" type="date" class="input" value="${today}" />
            </div>
            <div class="form-field">
              <label for="sim-time">通行时间</label>
              <input id="sim-time" name="passTime" type="time" class="input" value="10:30" />
            </div>
            <div class="form-field full">
              <button type="submit" id="btn-run-sim" class="btn btn-primary">执行通行验证</button>
            </div>
          </form>

          <div id="sim-result-box" style="margin-top:12px;">
            ${
              local.lastSimResult
                ? `<div class="${local.lastSimResult.allowed ? 'success-banner' : 'error-banner'}" role="status">
                    <strong>${local.lastSimResult.allowed ? '✔ 验证结果：允许放行' : '✖ 验证结果：拒绝通行'}</strong>
                    <div style="margin-top:4px;font-size:12px;">原因：${escapeHtml(local.lastSimResult.reason)}</div>
                  </div>`
                : ''
            }
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-header"><strong>最近通行记录 (${local.accessLogs.length})</strong></div>
        <div class="card-body">
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>时间</th><th>门禁</th><th>人员</th><th>方式</th><th>结果</th><th>说明</th></tr></thead>
              <tbody>
                ${local.accessLogs
                  .slice(0, 10)
                  .map(
                    (l) => `<tr>
                      <td style="font-size:11.5px;white-space:nowrap;">${escapeHtml(l.time)}</td>
                      <td>${escapeHtml(l.deviceName)}</td>
                      <td>${escapeHtml(l.personName)}</td>
                      <td>${escapeHtml(l.method)}</td>
                      <td><span class="badge ${l.result === 'granted' ? 'badge-success' : 'badge-danger'}">${
                        l.result === 'granted' ? '放行' : '拒绝'
                      }</span></td>
                      <td style="font-size:12px;color:var(--text-secondary);">${escapeHtml(l.reason)}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  `

  root.querySelector('#btn-add-group')?.addEventListener('click', () => openAccessGroupModal(null))
  root.querySelectorAll('.js-edit-grp').forEach((b) => {
    b.addEventListener('click', () => {
      const g = local.accessGroups.find((x) => x.id === b.dataset.id)
      if (g) openAccessGroupModal(g)
    })
  })
  root.querySelectorAll('.js-sync-grp').forEach((b) => {
    b.addEventListener('click', async () => {
      await bridge.api(`/api/access-groups/${b.dataset.id}/sync`, { method: 'POST', body: {} })
      showToast('权限组已下发同步到门禁设备', 'success')
      await loadAccessGroupsAndLogs()
      renderAccessGroupsPage()
    })
  })

  root.querySelector('#sim-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    try {
      const res = await bridge.api('/api/access/simulate', {
        method: 'POST',
        body: Object.fromEntries(fd.entries()),
      })
      local.lastSimResult = res
      await loadAccessGroupsAndLogs()
      renderAccessGroupsPage()
    } catch (err) {
      showToast(err.message, 'error')
    }
  })
}

function openAccessGroupModal(grp) {
  const isEdit = Boolean(grp)
  const devChecks = local.accessDevices
    .map(
      (d) => `<label class="checkbox-item"><input type="checkbox" name="deviceIds" value="${escapeHtml(d.id)}" ${
        (grp?.deviceIds || []).includes(d.id) ? 'checked' : ''
      } /> ${escapeHtml(d.name)}</label>`,
    )
    .join('')
  const perChecks = local.personnel
    .map(
      (p) => `<label class="checkbox-item"><input type="checkbox" name="personnelIds" value="${escapeHtml(p.id)}" ${
        (grp?.personnelIds || []).includes(p.id) ? 'checked' : ''
      } /> ${escapeHtml(p.name)}</label>`,
    )
    .join('')

  openModal(
    isEdit ? `编辑权限组 · ${grp.name}` : '新增门禁权限组',
    `<div class="form-grid">
      <div class="form-field"><label>权限组名称 *</label><input name="name" class="input" required value="${escapeHtml(grp?.name || '')}" /></div>
      <div class="form-field"><label>所属组织</label><select name="orgId" class="select">${orgOptionsHtml(
        grp?.orgId || local.orgs[0]?.id,
      )}</select></div>
      <div class="form-field"><label>生效日期</label><input name="startDate" type="date" class="input" value="${escapeHtml(
        grp?.startDate || new Date().toISOString().slice(0, 10),
      )}" /></div>
      <div class="form-field"><label>失效日期（含当日）</label><input name="endDate" type="date" class="input" value="${escapeHtml(
        grp?.endDate || '2027-12-31',
      )}" /></div>
      <div class="form-field full"><label>允许通行时段</label><input name="timeWindow" class="input" value="${escapeHtml(
        grp?.timeWindow || '08:00-22:00',
      )}" placeholder="HH:mm-HH:mm" /></div>
      <div class="form-field full"><label>绑定门禁设备</label><div class="checkbox-grid">${devChecks}</div></div>
      <div class="form-field full"><label>绑定授权人员</label><div class="checkbox-grid">${perChecks}</div></div>
    </div>`,
    async (fd, form) => {
      const payload = Object.fromEntries(fd.entries())
      payload.deviceIds = [...form.querySelectorAll('input[name="deviceIds"]:checked')].map((i) => i.value)
      payload.personnelIds = [...form.querySelectorAll('input[name="personnelIds"]:checked')].map((i) => i.value)
      if (isEdit) {
        await bridge.api(`/api/access-groups/${grp.id}`, { method: 'PUT', body: payload })
        showToast('权限组已更新，请重新下发同步', 'success')
      } else {
        await bridge.api('/api/access-groups', { method: 'POST', body: payload })
        showToast('权限组创建成功', 'success')
      }
      await loadAccessGroupsAndLogs()
      renderAccessGroupsPage()
    },
    '保存',
    true,
  )
}

// ---------- 3. VIDEO DEVICES ----------
function renderVideoPage() {
  const canEdit = bridge.hasPerm('video:edit')
  const canPreview = bridge.hasPerm('video:preview')
  const cfg = getRuntimeConfig()

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">视频监控设备管理</h1>
        <p class="page-subtitle">微应用 device (:4402) · 管理 IPC/NVR 通道、录像计划与二级嵌套 iframe 实时视频流预览</p>
      </div>
      <div>
        ${canEdit ? '<button type="button" id="btn-add-video" class="btn btn-primary">+ 新增视频设备</button>' : ''}
      </div>
    </div>

    <section class="card">
      <div class="card-body">
        <div class="toolbar">
          <input id="vid-keyword" class="input" style="width:220px;" placeholder="摄像机编号 / 名称 / IP" value="${escapeHtml(
            local.videoFilter.keyword,
          )}" />
          <select id="vid-status" class="select" aria-label="视频设备状态">
            <option value="">全部状态</option>
            <option value="online" ${local.videoFilter.status === 'online' ? 'selected' : ''}>在线</option>
            <option value="offline" ${local.videoFilter.status === 'offline' ? 'selected' : ''}>离线</option>
          </select>
          <button type="button" id="btn-vid-search" class="btn btn-primary">查询</button>
          <button type="button" id="btn-vid-reset" class="btn">重置</button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>摄像机编号</th>
                <th>设备名称</th>
                <th>所属组织</th>
                <th>接入协议</th>
                <th>通道 / 分辨率</th>
                <th>IP 地址</th>
                <th>在线状态</th>
                <th>录像状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${
                local.videoDevices.length
                  ? local.videoDevices
                      .map(
                        (v) => `
                        <tr data-video-id="${escapeHtml(v.id)}">
                          <td><code>${escapeHtml(v.code)}</code></td>
                          <td><strong>${escapeHtml(v.name)}</strong></td>
                          <td>${escapeHtml(v.orgName)}</td>
                          <td><span class="badge badge-info">${escapeHtml(v.protocol)}</span></td>
                          <td>${v.channels}路 · ${escapeHtml(v.resolution)}</td>
                          <td><code>${escapeHtml(v.ip)}</code></td>
                          <td><span class="badge ${v.status === 'online' ? 'badge-success' : 'badge-danger'}">${
                            v.status === 'online' ? '在线' : '离线'
                          }</span></td>
                          <td><span class="badge ${v.recording ? 'badge-success' : 'badge-neutral'}">${
                            v.recording ? '录像中' : '已停止'
                          }</span></td>
                          <td>
                            <div style="display:flex;gap:4px;">
                              ${
                                canPreview
                                  ? `<button type="button" class="btn btn-sm btn-primary js-preview-cam" data-id="${escapeHtml(v.id)}">实时预览</button>`
                                  : ''
                              }
                              ${
                                canEdit
                                  ? `<button type="button" class="btn btn-sm js-toggle-rec" data-id="${escapeHtml(v.id)}">${
                                      v.recording ? '停止录像' : '开启录像'
                                    }</button>`
                                  : ''
                              }
                              <button type="button" class="btn btn-sm js-locate-cam" data-id="${escapeHtml(v.id)}">地图定位</button>
                            </div>
                          </td>
                        </tr>`,
                      )
                      .join('')
                  : '<tr><td colspan="9" class="empty-state">暂无匹配的视频监控设备</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `

  root.querySelector('#btn-vid-search').addEventListener('click', async () => {
    local.videoFilter.keyword = root.querySelector('#vid-keyword').value.trim()
    local.videoFilter.status = root.querySelector('#vid-status').value
    await loadVideoDevices()
    renderVideoPage()
  })

  root.querySelector('#btn-vid-reset').addEventListener('click', async () => {
    local.videoFilter = { keyword: '', status: '' }
    await loadVideoDevices()
    renderVideoPage()
  })

  root.querySelector('#btn-add-video')?.addEventListener('click', () => {
    openModal(
      '新增视频监控设备',
      `<div class="form-grid">
        <div class="form-field"><label>设备编号 *</label><input name="code" class="input" required placeholder="如 IPC-A2-01" /></div>
        <div class="form-field"><label>设备名称 *</label><input name="name" class="input" required placeholder="如 A栋二层大厅枪机" /></div>
        <div class="form-field"><label>所属组织</label><select name="orgId" class="select">${orgOptionsHtml(local.orgs[0]?.id)}</select></div>
        <div class="form-field"><label>接入协议</label><select name="protocol" class="select">
          <option value="GB28181">GB28181</option>
          <option value="RTSP">RTSP</option>
          <option value="ONVIF">ONVIF</option>
        </select></div>
        <div class="form-field"><label>通道数</label><input name="channels" type="number" class="input" value="1" min="1" max="32" /></div>
        <div class="form-field"><label>IP 地址</label><input name="ip" class="input" value="10.20.21.88" /></div>
      </div>`,
      async (fd) => {
        await bridge.api('/api/video-devices', { method: 'POST', body: Object.fromEntries(fd.entries()) })
        showToast('视频设备创建成功', 'success')
        await loadVideoDevices()
        renderVideoPage()
      },
    )
  })

  root.querySelectorAll('.js-preview-cam').forEach((b) => {
    b.addEventListener('click', () => {
      const cam = local.videoDevices.find((x) => x.id === b.dataset.id)
      if (!cam) return
      const playerUrl = `${cfg.apps.device}/player.html?cameraId=${encodeURIComponent(cam.id)}&name=${encodeURIComponent(
        cam.name,
      )}&status=${encodeURIComponent(cam.status)}&resolution=${encodeURIComponent(cam.resolution)}&token=${encodeURIComponent(
        bridge.state.token,
      )}`
      openModal(
        `实时视频监控 · ${cam.name}（嵌套 iframe 播放器）`,
        `<iframe id="nested-video-player" title="视频实时预览播放器" src="${escapeHtml(
          playerUrl,
        )}" style="width:100%;height:390px;border:1px solid var(--border);border-radius:8px;background:#020617;"></iframe>`,
        null,
        '',
        true,
      )
    })
  })

  root.querySelectorAll('.js-toggle-rec').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await bridge.api(`/api/video-devices/${b.dataset.id}/recording`, { method: 'POST', body: {} })
        showToast('录像状态已切换', 'success')
        await loadVideoDevices()
        renderVideoPage()
      } catch (err) {
        showToast(err.message, 'error')
      }
    })
  })

  root.querySelectorAll('.js-locate-cam').forEach((b) => {
    b.addEventListener('click', () => bridge.navigateShell('map', 'gis', { focusDeviceId: b.dataset.id }))
  })
}
