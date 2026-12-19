import { createMicroBridge, escapeHtml, showToast } from '/shared/micro-sdk.js'

const local = {
  tab: 'alarms',
  alarms: [],
  alarmFilter: { status: '', level: '' },
  config: null,
  auditLogs: [],
}

const root = document.getElementById('app')

const bridge = createMicroBridge(
  'config',
  async (state) => {
    local.tab = state.tab || 'alarms'
    await refreshCurrentTab()
  },
  async (msg) => {
    if (msg.type === 'STARSHIELD_ALARM_PUSH' && local.tab === 'alarms') {
      await loadAlarms()
      renderAlarmsPage()
    }
  },
)

async function loadAlarms() {
  const qs = new URLSearchParams()
  if (local.alarmFilter.status) qs.set('status', local.alarmFilter.status)
  if (local.alarmFilter.level) qs.set('level', local.alarmFilter.level)
  const data = await bridge.api('/api/alarms?' + qs.toString())
  local.alarms = data.items || []
}

async function loadConfig() {
  const data = await bridge.api('/api/config')
  local.config = data.config
}

async function loadAudit() {
  const data = await bridge.api('/api/audit')
  local.auditLogs = data.items || []
}

async function refreshCurrentTab() {
  try {
    if (local.tab === 'alarms') {
      await loadAlarms()
      renderAlarmsPage()
    } else if (local.tab === 'system-config') {
      await loadConfig()
      renderConfigPage()
    } else if (local.tab === 'audit') {
      await loadAudit()
      renderAuditPage()
    }
  } catch (err) {
    root.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`
  }
}

// ---------- 1. ALARMS CENTER ----------
function renderAlarmsPage() {
  const canHandle = bridge.hasPerm('alarm:handle')
  const unhandledCount = local.alarms.filter((a) => a.status === 'unhandled').length
  const criticalCount = local.alarms.filter((a) => a.level === 'critical' && a.status === 'unhandled').length

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">实时告警处置中心</h1>
        <p class="page-subtitle">微应用 config (:4404) · 集中接警、处置记录回填、跨微应用地图联动定位</p>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" id="btn-sim-alarm" class="btn btn-warning">模拟推送一条告警</button>
        ${
          canHandle
            ? '<button type="button" id="btn-handle-all" class="btn btn-primary">全部标记已处置</button>'
            : ''
        }
      </div>
    </div>

    <div class="stats-grid">
      <div class="stat-card"><div class="stat-label">告警总数</div><div class="stat-value">${local.alarms.length}</div></div>
      <div class="stat-card"><div class="stat-label">待处置告警</div><div class="stat-value" style="color:var(--danger);">${unhandledCount}</div></div>
      <div class="stat-card"><div class="stat-label">未处置高危告警</div><div class="stat-value" style="color:var(--warning);">${criticalCount}</div></div>
    </div>

    <section class="card">
      <div class="card-body">
        <div class="toolbar">
          <select id="alm-status" class="select" aria-label="处置状态">
            <option value="">全部状态</option>
            <option value="unhandled" ${local.alarmFilter.status === 'unhandled' ? 'selected' : ''}>待处置</option>
            <option value="handled" ${local.alarmFilter.status === 'handled' ? 'selected' : ''}>已处置</option>
          </select>
          <select id="alm-level" class="select" aria-label="告警级别">
            <option value="">全部级别</option>
            <option value="critical" ${local.alarmFilter.level === 'critical' ? 'selected' : ''}>高危</option>
            <option value="warning" ${local.alarmFilter.level === 'warning' ? 'selected' : ''}>中危</option>
            <option value="info" ${local.alarmFilter.level === 'info' ? 'selected' : ''}>提示</option>
          </select>
          <button type="button" id="btn-alm-search" class="btn btn-primary">筛选</button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>时间</th>
                <th>级别</th>
                <th>告警类型</th>
                <th>关联设备</th>
                <th>告警详情</th>
                <th>状态</th>
                <th>处置说明</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${
                local.alarms.length
                  ? local.alarms
                      .map(
                        (a) => `
                        <tr data-alarm-id="${escapeHtml(a.id)}">
                          <td style="font-size:11.5px;white-space:nowrap;">${escapeHtml(a.createdAt)}</td>
                          <td><span class="badge ${
                            a.level === 'critical' ? 'badge-danger' : a.level === 'warning' ? 'badge-warning' : 'badge-info'
                          }">${a.level === 'critical' ? '高危' : a.level === 'warning' ? '中危' : '提示'}</span></td>
                          <td><strong>${escapeHtml(a.type)}</strong></td>
                          <td>${escapeHtml(a.deviceName)}</td>
                          <td style="max-width:260px;font-size:12px;">${escapeHtml(a.message)}</td>
                          <td><span class="badge ${a.status === 'handled' ? 'badge-success' : 'badge-danger'}">${
                            a.status === 'handled' ? '已处置' : '待处置'
                          }</span></td>
                          <td style="font-size:12px;color:var(--text-secondary);">${escapeHtml(
                            a.handledNote ? `${a.handledBy}: ${a.handledNote}` : '-',
                          )}</td>
                          <td>
                            <div style="display:flex;gap:4px;">
                              <button type="button" class="btn btn-sm js-alm-map" data-dev="${escapeHtml(a.deviceId)}">地图定位</button>
                              ${
                                canHandle && a.status === 'unhandled'
                                  ? `<button type="button" class="btn btn-sm btn-primary js-alm-ack" data-id="${escapeHtml(a.id)}">确认处置</button>`
                                  : ''
                              }
                            </div>
                          </td>
                        </tr>`,
                      )
                      .join('')
                  : '<tr><td colspan="8" class="empty-state">暂无告警数据</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `

  root.querySelector('#btn-alm-search').addEventListener('click', async () => {
    local.alarmFilter.status = root.querySelector('#alm-status').value
    local.alarmFilter.level = root.querySelector('#alm-level').value
    await loadAlarms()
    renderAlarmsPage()
  })

  root.querySelector('#btn-sim-alarm').addEventListener('click', async () => {
    await bridge.api('/api/alarms/trigger', { method: 'POST', body: {} })
    showToast('已触发一条实时模拟告警推送', 'warning')
    await loadAlarms()
    renderAlarmsPage()
  })

  root.querySelector('#btn-handle-all')?.addEventListener('click', async () => {
    const res = await bridge.api('/api/alarms/handle-all', { method: 'POST', body: { note: '告警中心批量处置确认' } })
    showToast(`已批量处置 ${res.count} 条告警`, 'success')
    bridge.notifyShell('STARSHIELD_REFRESH_META')
    await loadAlarms()
    renderAlarmsPage()
  })

  root.querySelectorAll('.js-alm-map').forEach((b) => {
    b.addEventListener('click', () => bridge.navigateShell('map', 'gis', { focusDeviceId: b.dataset.dev }))
  })

  root.querySelectorAll('.js-alm-ack').forEach((b) => {
    b.addEventListener('click', async () => {
      await bridge.api(`/api/alarms/${b.dataset.id}/handle`, { method: 'POST', body: { note: '值班员已在告警中心核实处置' } })
      showToast('告警处置完成', 'success')
      bridge.notifyShell('STARSHIELD_REFRESH_META')
      await loadAlarms()
      renderAlarmsPage()
    })
  })
}

// ---------- 2. SYSTEM CONFIG ----------
function renderConfigPage() {
  const c = local.config
  const canEdit = bridge.hasPerm('config:edit')

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">系统参数与策略配置</h1>
        <p class="page-subtitle">微应用 config (:4404) · 配置平台安全阈值、权限/许可证到期提醒与实时报警推送策略</p>
      </div>
      <div>
        ${
          canEdit
            ? '<button type="button" id="btn-renew-license" class="btn btn-success">模拟续期企业许可证 (+180天)</button>'
            : ''
        }
      </div>
    </div>

    <form id="sys-config-form">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
        <section class="card">
          <div class="card-header"><strong>基础与登录安全参数</strong></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="form-field full">
                <label for="cfg-name">平台显示名称</label>
                <input id="cfg-name" name="platformName" class="input" ${!canEdit ? 'disabled' : ''} value="${escapeHtml(
                  c.platformName,
                )}" />
              </div>
              <div class="form-field">
                <label for="cfg-timeout">会话超时时间（分钟）</label>
                <input id="cfg-timeout" name="sessionTimeoutMinutes" type="number" min="5" max="480" class="input" ${
                  !canEdit ? 'disabled' : ''
                } value="${c.sessionTimeoutMinutes}" />
              </div>
              <div class="form-field">
                <label for="cfg-max-fail">登录失败锁定次数</label>
                <input id="cfg-max-fail" name="maxLoginFailures" type="number" min="3" max="10" class="input" ${
                  !canEdit ? 'disabled' : ''
                } value="${c.maxLoginFailures}" />
              </div>
              <div class="form-field full">
                <label for="cfg-pwd-len">密码最小长度要求</label>
                <input id="cfg-pwd-len" name="passwordMinLength" type="number" min="6" max="20" class="input" ${
                  !canEdit ? 'disabled' : ''
                } value="${c.passwordMinLength}" />
              </div>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><strong>权限到期提醒与报警推送策略</strong></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="form-field">
                <label for="cfg-lic">企业授权到期日</label>
                <input id="cfg-lic" name="licenseExpireAt" type="date" class="input" ${!canEdit ? 'disabled' : ''} value="${escapeHtml(
                  c.licenseExpireAt,
                )}" />
              </div>
              <div class="form-field">
                <label for="cfg-warn-days">到期提前预警天数</label>
                <input id="cfg-warn-days" name="expiryWarningDays" type="number" min="1" max="90" class="input" ${
                  !canEdit ? 'disabled' : ''
                } value="${c.expiryWarningDays}" />
              </div>
              <div class="form-field full">
                <label class="checkbox-item">
                  <input id="cfg-expiry-enabled" name="expiryReminderEnabled" type="checkbox" ${!canEdit ? 'disabled' : ''} ${
                    c.expiryReminderEnabled ? 'checked' : ''
                  } />
                  登录后自动弹出权限/授权到期提醒弹窗与顶栏横幅
                </label>
              </div>
              <div class="form-field full">
                <label class="checkbox-item">
                  <input id="cfg-alarm-enabled" name="alarmPushEnabled" type="checkbox" ${!canEdit ? 'disabled' : ''} ${
                    c.alarmPushEnabled ? 'checked' : ''
                  } />
                  开启实时报警消息 SSE 定时推送
                </label>
              </div>
              <div class="form-field">
                <label for="cfg-alarm-interval">实时告警推送间隔（秒）</label>
                <input id="cfg-alarm-interval" name="alarmPushIntervalSec" type="number" min="8" max="300" class="input" ${
                  !canEdit ? 'disabled' : ''
                } value="${c.alarmPushIntervalSec}" />
              </div>
              <div class="form-field" style="justify-content:flex-end;">
                <label class="checkbox-item">
                  <input id="cfg-critical-pop" name="criticalPopupEnabled" type="checkbox" ${!canEdit ? 'disabled' : ''} ${
                    c.criticalPopupEnabled ? 'checked' : ''
                  } />
                  高危告警右下角强弹窗提醒
                </label>
              </div>
            </div>
          </div>
        </section>
      </div>

      ${
        canEdit
          ? `<div style="margin-top:14px;display:flex;justify-content:flex-end;gap:10px;">
              <button type="submit" id="btn-save-config" class="btn btn-primary">保存系统配置</button>
            </div>`
          : '<div class="error-banner" style="margin-top:14px;">当前账号仅有系统配置只读权限，无法修改保存。</div>'
      }
    </form>
  `

  root.querySelector('#btn-renew-license')?.addEventListener('click', async () => {
    try {
      const res = await bridge.api('/api/config/renew-license', { method: 'POST', body: { extendDays: 180 } })
      showToast(`企业授权已成功续期至 ${res.licenseExpireAt}`, 'success')
      bridge.notifyShell('STARSHIELD_REFRESH_META')
      await loadConfig()
      renderConfigPage()
    } catch (err) {
      showToast(err.message, 'error')
    }
  })

  root.querySelector('#sys-config-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    if (!canEdit) return
    const payload = {
      platformName: root.querySelector('#cfg-name').value.trim(),
      sessionTimeoutMinutes: Number(root.querySelector('#cfg-timeout').value),
      maxLoginFailures: Number(root.querySelector('#cfg-max-fail').value),
      passwordMinLength: Number(root.querySelector('#cfg-pwd-len').value),
      licenseExpireAt: root.querySelector('#cfg-lic').value,
      expiryWarningDays: Number(root.querySelector('#cfg-warn-days').value),
      expiryReminderEnabled: root.querySelector('#cfg-expiry-enabled').checked,
      alarmPushEnabled: root.querySelector('#cfg-alarm-enabled').checked,
      alarmPushIntervalSec: Number(root.querySelector('#cfg-alarm-interval').value),
      criticalPopupEnabled: root.querySelector('#cfg-critical-pop').checked,
    }
    try {
      await bridge.api('/api/config', { method: 'PUT', body: payload })
      showToast('系统配置已保存并广播生效', 'success')
      bridge.notifyShell('STARSHIELD_REFRESH_META')
      await loadConfig()
      renderConfigPage()
    } catch (err) {
      showToast(err.message, 'error')
    }
  })
}

// ---------- 3. AUDIT LOGS ----------
function renderAuditPage() {
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">系统操作审计日志</h1>
        <p class="page-subtitle">微应用 config (:4404) · 追踪登录认证、组织变更、远程开门与配置修改记录</p>
      </div>
      <div>
        <button type="button" id="btn-audit-refresh" class="btn">刷新日志</button>
      </div>
    </div>

    <section class="card">
      <div class="card-body">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>时间</th><th>操作人</th><th>所属模块</th><th>动作</th><th>操作详情</th></tr></thead>
            <tbody>
              ${local.auditLogs
                .map(
                  (a) => `<tr>
                    <td style="font-size:11.5px;white-space:nowrap;">${escapeHtml(a.time)}</td>
                    <td><strong>${escapeHtml(a.operator)}</strong></td>
                    <td><span class="badge badge-info">${escapeHtml(a.module)}</span></td>
                    <td>${escapeHtml(a.action)}</td>
                    <td>${escapeHtml(a.detail)}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `

  root.querySelector('#btn-audit-refresh').addEventListener('click', async () => {
    await loadAudit()
    renderAuditPage()
  })
}
