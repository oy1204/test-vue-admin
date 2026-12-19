import { createMicroBridge, escapeHtml, showToast } from '/shared/micro-sdk.js'

const ALL_PERMISSIONS = [
  { key: 'org:view', label: '组织查看' },
  { key: 'org:edit', label: '组织增删改' },
  { key: 'personnel:view', label: '人员查看' },
  { key: 'personnel:edit', label: '人员增删改' },
  { key: 'user:view', label: '用户查看' },
  { key: 'user:edit', label: '用户管理' },
  { key: 'role:view', label: '角色查看' },
  { key: 'role:edit', label: '角色管理' },
  { key: 'access:view', label: '门禁查看' },
  { key: 'access:edit', label: '门禁维护' },
  { key: 'access:control', label: '门禁远程控制' },
  { key: 'video:view', label: '视频查看' },
  { key: 'video:edit', label: '视频维护' },
  { key: 'video:preview', label: '视频实时预览' },
  { key: 'map:view', label: '地图查看' },
  { key: 'map:edit', label: '地图点位编辑' },
  { key: 'alarm:view', label: '告警查看' },
  { key: 'alarm:handle', label: '告警处置' },
  { key: 'config:view', label: '配置查看' },
  { key: 'config:edit', label: '配置修改' },
]

const DATA_SCOPE_LABEL = {
  all: '全部组织',
  subtree: '本级及下级组织',
  self: '仅本级组织',
}

const local = {
  tab: 'orgs',
  orgs: [],
  collapsedOrgIds: new Set(),
  selectedOrgId: '',
  orgSearch: '',
  personnel: [],
  personnelFilter: { orgId: '', keyword: '', status: '' },
  users: [],
  userFilter: { keyword: '', status: '' },
  roles: [],
}

const root = document.getElementById('app')
const modalRoot = document.getElementById('modal-root')

const bridge = createMicroBridge('iam', async (state) => {
  local.tab = state.tab || 'orgs'
  await refreshCurrentTab()
})

function closeModal() {
  modalRoot.innerHTML = ''
}

function openModal(title, bodyHtml, onSubmit, submitText = '保存') {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal">
        <div class="modal-header">
          <h3 class="modal-title">${escapeHtml(title)}</h3>
          <button type="button" class="btn btn-sm btn-ghost js-close" aria-label="关闭">×</button>
        </div>
        <form id="modal-form">
          <div class="modal-body">
            <div id="modal-error" class="error-banner hidden" role="alert"></div>
            ${bodyHtml}
          </div>
          <div class="modal-footer">
            <button type="button" class="btn js-close">取消</button>
            <button type="submit" class="btn btn-primary">${escapeHtml(submitText)}</button>
          </div>
        </form>
      </div>
    </div>
  `
  modalRoot.querySelectorAll('.js-close').forEach((b) => b.addEventListener('click', closeModal))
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

function buildOrgChildrenMap(orgs) {
  const map = new Map()
  const idSet = new Set(orgs.map((o) => o.id))
  for (const o of orgs) {
    const pid = o.parentId && idSet.has(o.parentId) ? o.parentId : '__root__'
    if (!map.has(pid)) map.set(pid, [])
    map.get(pid).push(o)
  }
  return map
}

function renderOrgTreeHtml(orgs, selectedId, filterText = '') {
  const q = filterText.trim().toLowerCase()
  const childrenMap = buildOrgChildrenMap(orgs)
  const renderBranch = (parentKey, depth) => {
    const nodes = childrenMap.get(parentKey) || []
    let html = ''
    for (const n of nodes) {
      const kids = childrenMap.get(n.id) || []
      const collapsed = local.collapsedOrgIds.has(n.id)
      const matches = !q || n.name.toLowerCase().includes(q) || n.code.toLowerCase().includes(q)
      const childHtml = !collapsed ? renderBranch(n.id, depth + 1) : ''
      if (!matches && !childHtml) continue
      html += `
        <div class="tree-node ${selectedId === n.id ? 'selected' : ''}" data-org-id="${escapeHtml(n.id)}" style="padding-left:${
        8 + depth * 16
      }px;">
          <div style="display:flex;align-items:center;gap:4px;min-width:0;">
            ${
              kids.length
                ? `<button type="button" class="tree-toggle" data-toggle-org="${escapeHtml(n.id)}" aria-label="展开折叠">${
                    collapsed ? '▸' : '▾'
                  }</button>`
                : '<span style="display:inline-block;width:18px;"></span>'
            }
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(n.name)}</span>
          </div>
          <span class="badge badge-neutral">L${n.level}</span>
        </div>
        ${childHtml}
      `
    }
    return html
  }
  return renderBranch('__root__', 0) || '<div class="empty-state">无匹配组织节点</div>'
}

function orgOptionsHtml(selectedId = '') {
  return local.orgs
    .map(
      (o) =>
        `<option value="${escapeHtml(o.id)}" ${o.id === selectedId ? 'selected' : ''}>${'— '.repeat(
          Math.max(0, o.level - 1),
        )}${escapeHtml(o.name)} (${escapeHtml(o.code)})</option>`,
    )
    .join('')
}

async function loadOrgs() {
  const data = await bridge.api('/api/orgs')
  local.orgs = data.items || []
  if (!local.selectedOrgId && local.orgs.length) {
    local.selectedOrgId = local.orgs[0].id
  } else if (local.selectedOrgId && !local.orgs.some((o) => o.id === local.selectedOrgId)) {
    local.selectedOrgId = local.orgs[0]?.id || ''
  }
}

async function loadPersonnel() {
  const qs = new URLSearchParams()
  if (local.personnelFilter.orgId) qs.set('orgId', local.personnelFilter.orgId)
  if (local.personnelFilter.keyword) qs.set('keyword', local.personnelFilter.keyword)
  if (local.personnelFilter.status) qs.set('status', local.personnelFilter.status)
  const data = await bridge.api('/api/personnel?' + qs.toString())
  local.personnel = data.items || []
}

async function loadUsers() {
  const qs = new URLSearchParams()
  if (local.userFilter.keyword) qs.set('keyword', local.userFilter.keyword)
  if (local.userFilter.status) qs.set('status', local.userFilter.status)
  const data = await bridge.api('/api/users?' + qs.toString())
  local.users = data.items || []
}

async function loadRoles() {
  const data = await bridge.api('/api/roles')
  local.roles = data.items || []
}

async function refreshCurrentTab() {
  try {
    await loadOrgs()
    if (local.tab === 'orgs') {
      await loadPersonnel()
      renderOrgsPage()
    } else if (local.tab === 'personnel') {
      await loadPersonnel()
      renderPersonnelPage()
    } else if (local.tab === 'users') {
      await Promise.all([loadUsers(), loadRoles(), loadPersonnel()])
      renderUsersPage()
    } else if (local.tab === 'roles') {
      await loadRoles()
      renderRolesPage()
    }
  } catch (err) {
    root.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`
  }
}

// ---------- 1. ORGS PAGE ----------
function renderOrgsPage() {
  const selected = local.orgs.find((o) => o.id === local.selectedOrgId) || local.orgs[0]
  const directChildren = selected ? local.orgs.filter((o) => o.parentId === selected.id) : []
  const directPersonnel = selected ? local.personnel.filter((p) => p.orgId === selected.id) : []
  const canEdit = bridge.hasPerm('org:edit')

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">多级组织架构管理</h1>
        <p class="page-subtitle">微应用 iam (:4401) · 管理集团至班组四级组织树及数据权限边界</p>
      </div>
      <div>
        ${
          canEdit
            ? '<button type="button" id="btn-add-child-org" class="btn btn-primary">+ 新增子组织</button>'
            : ''
        }
      </div>
    </div>

    <div class="split-layout">
      <section class="card">
        <div class="card-header">
          <strong>组织树 (${local.orgs.length})</strong>
        </div>
        <div class="card-body" style="padding:10px;">
          <input id="org-tree-search" class="input" style="width:100%;margin-bottom:8px;" placeholder="搜索组织名称或编码..." value="${escapeHtml(
            local.orgSearch,
          )}" />
          <div id="org-tree-list">${renderOrgTreeHtml(local.orgs, selected?.id, local.orgSearch)}</div>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <strong>${selected ? escapeHtml(selected.name) : '未选择组织'}</strong>
          <div style="display:flex;gap:8px;">
            ${
              canEdit && selected
                ? '<button type="button" id="btn-edit-org" class="btn btn-sm">编辑组织</button>'
                : ''
            }
            ${
              canEdit && selected && selected.parentId
                ? '<button type="button" id="btn-delete-org" class="btn btn-sm btn-danger">删除组织</button>'
                : ''
            }
          </div>
        </div>
        <div class="card-body">
          ${
            selected
              ? `
              <div class="stats-grid">
                <div class="stat-card"><div class="stat-label">组织编码</div><div class="stat-value" style="font-size:16px;">${escapeHtml(
                  selected.code,
                )}</div></div>
                <div class="stat-card"><div class="stat-label">组织层级</div><div class="stat-value">第 ${selected.level} 级</div></div>
                <div class="stat-card"><div class="stat-label">直属下级组织</div><div class="stat-value">${directChildren.length}</div></div>
                <div class="stat-card"><div class="stat-label">直属在册人员</div><div class="stat-value">${directPersonnel.length}</div></div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:12px;background:#f8fafc;border-radius:8px;border:1px solid var(--border);margin-bottom:14px;">
                <div><span style="color:var(--text-muted);">负责人：</span><strong>${escapeHtml(selected.leader || '-')}</strong></div>
                <div><span style="color:var(--text-muted);">联系电话：</span><strong>${escapeHtml(selected.phone || '-')}</strong></div>
                <div><span style="color:var(--text-muted);">排序号：</span><strong>${selected.sort}</strong></div>
              </div>
              <h3 style="margin:0 0 8px;font-size:14px;">直属下级组织</h3>
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th>组织名称</th><th>编码</th><th>层级</th><th>负责人</th><th>联系电话</th></tr></thead>
                  <tbody>
                    ${
                      directChildren.length
                        ? directChildren
                            .map(
                              (c) => `<tr><td>${escapeHtml(c.name)}</td><td>${escapeHtml(c.code)}</td><td>L${c.level}</td><td>${escapeHtml(
                                c.leader,
                              )}</td><td>${escapeHtml(c.phone)}</td></tr>`,
                            )
                            .join('')
                        : '<tr><td colspan="5" class="empty-state">当前组织暂无下级子组织</td></tr>'
                    }
                  </tbody>
                </table>
              </div>`
              : '<div class="empty-state">请从左侧选择组织节点</div>'
          }
        </div>
      </section>
    </div>
  `

  root.querySelector('#org-tree-search').addEventListener('input', (e) => {
    local.orgSearch = e.target.value
    root.querySelector('#org-tree-list').innerHTML = renderOrgTreeHtml(local.orgs, selected?.id, local.orgSearch)
    bindOrgTreeEvents(renderOrgsPage, (id) => {
      local.selectedOrgId = id
      renderOrgsPage()
    })
  })

  bindOrgTreeEvents(renderOrgsPage, (id) => {
    local.selectedOrgId = id
    renderOrgsPage()
  })

  root.querySelector('#btn-add-child-org')?.addEventListener('click', () => {
    openModal(
      '新增子组织',
      `<div class="form-grid">
        <div class="form-field full"><label>上级组织</label><select name="parentId" class="select">${orgOptionsHtml(
          selected?.id,
        )}</select></div>
        <div class="form-field"><label>组织名称 *</label><input name="name" class="input" required placeholder="如 A栋2F测试实验室" /></div>
        <div class="form-field"><label>组织编码 *</label><input name="code" class="input" required placeholder="如 LAB-A2" /></div>
        <div class="form-field"><label>负责人</label><input name="leader" class="input" placeholder="姓名" /></div>
        <div class="form-field"><label>联系电话</label><input name="phone" class="input" placeholder="办公电话" /></div>
      </div>`,
      async (fd) => {
        await bridge.api('/api/orgs', {
          method: 'POST',
          body: Object.fromEntries(fd.entries()),
        })
        showToast('组织创建成功', 'success')
        await refreshCurrentTab()
      },
      '创建组织',
    )
  })

  root.querySelector('#btn-edit-org')?.addEventListener('click', () => {
    if (!selected) return
    openModal(
      '编辑组织信息',
      `<div class="form-grid">
        <div class="form-field"><label>组织名称 *</label><input name="name" class="input" required value="${escapeHtml(
          selected.name,
        )}" /></div>
        <div class="form-field"><label>排序号</label><input name="sort" type="number" class="input" value="${selected.sort}" /></div>
        <div class="form-field"><label>负责人</label><input name="leader" class="input" value="${escapeHtml(selected.leader)}" /></div>
        <div class="form-field"><label>联系电话</label><input name="phone" class="input" value="${escapeHtml(selected.phone)}" /></div>
      </div>`,
      async (fd) => {
        await bridge.api(`/api/orgs/${selected.id}`, {
          method: 'PUT',
          body: Object.fromEntries(fd.entries()),
        })
        showToast('组织信息已更新', 'success')
        await refreshCurrentTab()
      },
    )
  })

  root.querySelector('#btn-delete-org')?.addEventListener('click', async () => {
    if (!selected) return
    try {
      await bridge.api(`/api/orgs/${selected.id}`, { method: 'DELETE' })
      showToast(`已删除组织「${selected.name}」`, 'success')
      local.selectedOrgId = ''
      await refreshCurrentTab()
    } catch (err) {
      showToast(err.message, 'error')
    }
  })
}

function bindOrgTreeEvents(rerender, onSelect) {
  root.querySelectorAll('[data-toggle-org]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const id = btn.dataset.toggleOrg
      if (local.collapsedOrgIds.has(id)) local.collapsedOrgIds.delete(id)
      else local.collapsedOrgIds.add(id)
      rerender()
    })
  })
  root.querySelectorAll('[data-org-id]').forEach((node) => {
    node.addEventListener('click', () => onSelect(node.dataset.orgId))
  })
}

// ---------- 2. PERSONNEL PAGE ----------
function renderPersonnelPage() {
  const canEdit = bridge.hasPerm('personnel:edit')
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">人员档案管理</h1>
        <p class="page-subtitle">微应用 iam (:4401) · 按多级组织联动管理员工档案、门禁卡号与人脸采集状态</p>
      </div>
      <div>
        ${canEdit ? '<button type="button" id="btn-add-person" class="btn btn-primary">+ 新增人员</button>' : ''}
      </div>
    </div>

    <div class="split-layout">
      <section class="card">
        <div class="card-header">
          <strong>按组织筛选</strong>
          <button type="button" id="btn-org-all" class="btn btn-sm btn-ghost">全部</button>
        </div>
        <div class="card-body" style="padding:10px;">
          <div id="per-org-tree">${renderOrgTreeHtml(local.orgs, local.personnelFilter.orgId)}</div>
        </div>
      </section>

      <section class="card">
        <div class="card-body">
          <div class="toolbar">
            <input id="per-keyword" class="input" style="width:220px;" placeholder="姓名 / 工号 / 手机号 / 卡号" value="${escapeHtml(
              local.personnelFilter.keyword,
            )}" />
            <select id="per-status" class="select" aria-label="人员在职状态">
              <option value="">全部状态</option>
              <option value="active" ${local.personnelFilter.status === 'active' ? 'selected' : ''}>在职</option>
              <option value="resigned" ${local.personnelFilter.status === 'resigned' ? 'selected' : ''}>离职</option>
            </select>
            <button type="button" id="btn-per-search" class="btn btn-primary">查询</button>
            <button type="button" id="btn-per-reset" class="btn">重置</button>
            <div class="toolbar-spacer"></div>
            <span style="color:var(--text-muted);font-size:12px;">共 <strong id="per-total">${local.personnel.length}</strong> 条档案</span>
          </div>

          <div class="table-wrap">
            <table class="table" id="personnel-table">
              <thead>
                <tr>
                  <th>工号</th>
                  <th>姓名</th>
                  <th>所属组织</th>
                  <th>岗位</th>
                  <th>手机号</th>
                  <th>门禁卡号</th>
                  <th>人脸</th>
                  <th>通行有效期</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${
                  local.personnel.length
                    ? local.personnel
                        .map(
                          (p) => `
                          <tr data-person-id="${escapeHtml(p.id)}">
                            <td><code>${escapeHtml(p.empNo)}</code></td>
                            <td><strong>${escapeHtml(p.name)}</strong></td>
                            <td>${escapeHtml(p.orgName)}</td>
                            <td>${escapeHtml(p.title)}</td>
                            <td>${escapeHtml(p.phone)}</td>
                            <td><code>${escapeHtml(p.cardNo)}</code></td>
                            <td><span class="badge ${
                              p.faceStatus === 'enrolled'
                                ? 'badge-success'
                                : p.faceStatus === 'pending'
                                ? 'badge-warning'
                                : 'badge-neutral'
                            }">${p.faceStatus === 'enrolled' ? '已录入' : p.faceStatus === 'pending' ? '待审核' : '未采集'}</span></td>
                            <td style="font-size:12px;">${escapeHtml(p.validFrom)} ~ ${escapeHtml(p.validTo)}</td>
                            <td><span class="badge ${p.status === 'active' ? 'badge-success' : 'badge-neutral'}">${
                              p.status === 'active' ? '在职' : '离职'
                            }</span></td>
                            <td>
                              ${
                                canEdit
                                  ? `<div style="display:flex;gap:4px;">
                                      <button type="button" class="btn btn-sm js-edit-per" data-id="${escapeHtml(p.id)}">编辑</button>
                                      <button type="button" class="btn btn-sm js-toggle-per" data-id="${escapeHtml(p.id)}">${
                                        p.status === 'active' ? '离职' : '复职'
                                      }</button>
                                    </div>`
                                  : '<span style="color:var(--text-muted);">只读</span>'
                              }
                            </td>
                          </tr>`,
                        )
                        .join('')
                    : '<tr><td colspan="10" class="empty-state">暂无符合条件的人员记录</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  `

  bindOrgTreeEvents(renderPersonnelPage, async (id) => {
    local.personnelFilter.orgId = id
    await loadPersonnel()
    renderPersonnelPage()
  })

  root.querySelector('#btn-org-all').addEventListener('click', async () => {
    local.personnelFilter.orgId = ''
    await loadPersonnel()
    renderPersonnelPage()
  })

  root.querySelector('#btn-per-search').addEventListener('click', async () => {
    local.personnelFilter.keyword = root.querySelector('#per-keyword').value.trim()
    local.personnelFilter.status = root.querySelector('#per-status').value
    await loadPersonnel()
    renderPersonnelPage()
  })

  root.querySelector('#btn-per-reset').addEventListener('click', () => {
    local.personnelFilter.keyword = ''
    local.personnelFilter.status = ''
    root.querySelector('#per-keyword').value = ''
    root.querySelector('#per-status').value = ''
  })

  root.querySelector('#btn-add-person')?.addEventListener('click', () => openPersonFormModal(null))
  root.querySelectorAll('.js-edit-per').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = local.personnel.find((x) => x.id === btn.dataset.id)
      if (p) openPersonFormModal(p)
    })
  })
  root.querySelectorAll('.js-toggle-per').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const p = local.personnel.find((x) => x.id === btn.dataset.id)
      if (!p) return
      const nextStatus = p.status === 'active' ? 'resigned' : 'active'
      await bridge.api(`/api/personnel/${p.id}`, { method: 'PUT', body: { status: nextStatus } })
      showToast(`已将 ${p.name} 设为${nextStatus === 'active' ? '在职' : '离职'}`, 'success')
      await loadPersonnel()
      renderPersonnelPage()
    })
  })
}

function openPersonFormModal(person) {
  const isEdit = Boolean(person)
  openModal(
    isEdit ? `编辑人员 · ${person.name}` : '新增人员档案',
    `<div class="form-grid">
      <div class="form-field"><label>工号 *</label><input name="empNo" class="input" required ${isEdit ? 'disabled' : ''} value="${escapeHtml(
        person?.empNo || '',
      )}" placeholder="如 SS1020" /></div>
      <div class="form-field"><label>姓名 *</label><input name="name" class="input" required value="${escapeHtml(person?.name || '')}" /></div>
      <div class="form-field full"><label>所属组织 *</label><select name="orgId" class="select">${orgOptionsHtml(
        person?.orgId || local.personnelFilter.orgId || local.orgs[0]?.id,
      )}</select></div>
      <div class="form-field"><label>手机号</label><input name="phone" class="input" value="${escapeHtml(person?.phone || '')}" /></div>
      <div class="form-field"><label>岗位</label><input name="title" class="input" value="${escapeHtml(person?.title || '')}" /></div>
      <div class="form-field"><label>门禁卡号</label><input name="cardNo" class="input" value="${escapeHtml(
        person?.cardNo || '',
      )}" placeholder="留空自动生成" /></div>
      <div class="form-field"><label>人脸状态</label><select name="faceStatus" class="select">
        <option value="enrolled" ${person?.faceStatus === 'enrolled' ? 'selected' : ''}>已录入</option>
        <option value="pending" ${!person || person?.faceStatus === 'pending' ? 'selected' : ''}>待审核</option>
        <option value="none" ${person?.faceStatus === 'none' ? 'selected' : ''}>未采集</option>
      </select></div>
      <div class="form-field"><label>有效期起</label><input name="validFrom" type="date" class="input" value="${escapeHtml(
        person?.validFrom || new Date().toISOString().slice(0, 10),
      )}" /></div>
      <div class="form-field"><label>有效期止</label><input name="validTo" type="date" class="input" value="${escapeHtml(
        person?.validTo || '2027-12-31',
      )}" /></div>
    </div>`,
    async (fd) => {
      const payload = Object.fromEntries(fd.entries())
      if (isEdit) {
        await bridge.api(`/api/personnel/${person.id}`, { method: 'PUT', body: payload })
        showToast('人员档案已更新', 'success')
      } else {
        await bridge.api('/api/personnel', { method: 'POST', body: payload })
        showToast('人员创建成功', 'success')
      }
      await loadPersonnel()
      renderPersonnelPage()
    },
  )
}

// ---------- 3. USERS PAGE ----------
function renderUsersPage() {
  const canEdit = bridge.hasPerm('user:edit')
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">系统用户账号管理</h1>
        <p class="page-subtitle">微应用 iam (:4401) · 管理平台登录账号、角色分配、账号有效期与启停状态</p>
      </div>
      <div>
        ${canEdit ? '<button type="button" id="btn-add-user" class="btn btn-primary">+ 新增用户账号</button>' : ''}
      </div>
    </div>

    <section class="card">
      <div class="card-body">
        <div class="toolbar">
          <input id="usr-keyword" class="input" style="width:220px;" placeholder="登录名 / 显示名" value="${escapeHtml(
            local.userFilter.keyword,
          )}" />
          <select id="usr-status" class="select" aria-label="账号状态">
            <option value="">全部状态</option>
            <option value="active" ${local.userFilter.status === 'active' ? 'selected' : ''}>启用</option>
            <option value="disabled" ${local.userFilter.status === 'disabled' ? 'selected' : ''}>已停用</option>
          </select>
          <button type="button" id="btn-usr-search" class="btn btn-primary">查询</button>
          <div class="toolbar-spacer"></div>
          <span style="font-size:12px;color:var(--text-muted);">共 <strong>${local.users.length}</strong> 个账号</span>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>登录账号</th>
                <th>显示名称</th>
                <th>所属组织</th>
                <th>绑定角色</th>
                <th>授权到期日</th>
                <th>状态</th>
                <th>最近登录</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${
                local.users.length
                  ? local.users
                      .map(
                        (u) => `
                        <tr data-user-id="${escapeHtml(u.id)}">
                          <td><strong>${escapeHtml(u.username)}</strong></td>
                          <td>${escapeHtml(u.displayName)}</td>
                          <td>${escapeHtml(u.orgName)}</td>
                          <td>${(u.roleNames || [])
                            .map((r) => `<span class="badge badge-info">${escapeHtml(r)}</span>`)
                            .join(' ')}</td>
                          <td>${escapeHtml(u.expireAt || '-')}</td>
                          <td><span class="badge ${u.status === 'active' ? 'badge-success' : 'badge-danger'}">${
                            u.status === 'active' ? '启用' : '已停用'
                          }</span></td>
                          <td style="font-size:12px;color:var(--text-muted);">${escapeHtml(u.lastLoginAt || '从未登录')}</td>
                          <td>
                            ${
                              canEdit
                                ? `<div style="display:flex;gap:4px;">
                                    <button type="button" class="btn btn-sm js-edit-usr" data-id="${escapeHtml(u.id)}">编辑</button>
                                    <button type="button" class="btn btn-sm ${
                                      u.status === 'active' ? 'btn-danger' : 'btn-success'
                                    } js-toggle-usr" data-id="${escapeHtml(u.id)}" ${u.username === 'admin' ? 'disabled' : ''}>${
                                      u.status === 'active' ? '停用' : '启用'
                                    }</button>
                                    <button type="button" class="btn btn-sm js-reset-pwd" data-id="${escapeHtml(u.id)}">重置密码</button>
                                  </div>`
                                : '<span style="color:var(--text-muted);">只读</span>'
                            }
                          </td>
                        </tr>`,
                      )
                      .join('')
                  : '<tr><td colspan="8" class="empty-state">暂无匹配账号</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `

  root.querySelector('#btn-usr-search').addEventListener('click', async () => {
    local.userFilter.keyword = root.querySelector('#usr-keyword').value.trim()
    local.userFilter.status = root.querySelector('#usr-status').value
    await loadUsers()
    renderUsersPage()
  })

  root.querySelector('#btn-add-user')?.addEventListener('click', () => openUserModal(null))
  root.querySelectorAll('.js-edit-usr').forEach((b) => {
    b.addEventListener('click', () => {
      const u = local.users.find((x) => x.id === b.dataset.id)
      if (u) openUserModal(u)
    })
  })
  root.querySelectorAll('.js-toggle-usr').forEach((b) => {
    b.addEventListener('click', async () => {
      const u = local.users.find((x) => x.id === b.dataset.id)
      if (!u) return
      const next = u.status === 'active' ? 'disabled' : 'active'
      try {
        await bridge.api(`/api/users/${u.id}`, { method: 'PUT', body: { status: next } })
        showToast(`账号 ${u.username} 已${next === 'active' ? '启用' : '停用'}`, 'success')
        await loadUsers()
        renderUsersPage()
      } catch (err) {
        showToast(err.message, 'error')
      }
    })
  })
  root.querySelectorAll('.js-reset-pwd').forEach((b) => {
    b.addEventListener('click', async () => {
      const u = local.users.find((x) => x.id === b.dataset.id)
      if (!u) return
      await bridge.api(`/api/users/${u.id}/reset-password`, { method: 'POST', body: { password: 'Star@2026' } })
      showToast(`已将 ${u.username} 密码重置为 Star@2026`, 'success')
    })
  })
}

function openUserModal(user) {
  const isEdit = Boolean(user)
  const roleChecks = local.roles
    .map(
      (r) => `<label class="checkbox-item"><input type="checkbox" name="roleIds" value="${escapeHtml(r.id)}" ${
        (user?.roleIds || []).includes(r.id) ? 'checked' : ''
      } /> ${escapeHtml(r.name)}</label>`,
    )
    .join('')

  openModal(
    isEdit ? `编辑用户 · ${user.username}` : '新增系统用户',
    `<div class="form-grid">
      <div class="form-field"><label>登录账号 *</label><input name="username" class="input" required ${isEdit ? 'disabled' : ''} value="${escapeHtml(
        user?.username || '',
      )}" /></div>
      <div class="form-field"><label>显示名称 *</label><input name="displayName" class="input" required value="${escapeHtml(
        user?.displayName || '',
      )}" /></div>
      ${
        !isEdit
          ? '<div class="form-field full"><label>初始密码 *</label><input name="password" type="password" class="input" required placeholder="至少 8 位" value="Star@2026" /></div>'
          : ''
      }
      <div class="form-field"><label>所属组织 *</label><select name="orgId" class="select">${orgOptionsHtml(
        user?.orgId || local.orgs[0]?.id,
      )}</select></div>
      <div class="form-field"><label>授权到期日</label><input name="expireAt" type="date" class="input" value="${escapeHtml(
        user?.expireAt || '2027-12-31',
      )}" /></div>
      <div class="form-field full"><label>分配角色</label><div class="checkbox-grid">${roleChecks}</div></div>
    </div>`,
    async (fd, form) => {
      const payload = Object.fromEntries(fd.entries())
      payload.roleIds = [...form.querySelectorAll('input[name="roleIds"]:checked')].map((i) => i.value)
      if (!payload.roleIds.length) throw new Error('请至少选择一个角色')
      if (isEdit) {
        await bridge.api(`/api/users/${user.id}`, { method: 'PUT', body: payload })
        showToast('用户信息已更新', 'success')
      } else {
        await bridge.api('/api/users', { method: 'POST', body: payload })
        showToast('用户账号创建成功', 'success')
      }
      await loadUsers()
      renderUsersPage()
    },
  )
}

// ---------- 4. ROLES PAGE ----------
function renderRolesPage() {
  const canEdit = bridge.hasPerm('role:edit')
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">角色与权限配置</h1>
        <p class="page-subtitle">微应用 iam (:4401) · 配置角色数据范围（全部 / 本级及下级 / 仅本级）与细粒度功能菜单权限</p>
      </div>
      <div>
        ${canEdit ? '<button type="button" id="btn-add-role" class="btn btn-primary">+ 新增角色</button>' : ''}
      </div>
    </div>

    <section class="card">
      <div class="card-body">
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>角色编码</th>
                <th>角色名称</th>
                <th>组织数据范围</th>
                <th>关联用户数</th>
                <th>功能权限项</th>
                <th>说明</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${local.roles
                .map(
                  (r) => `
                  <tr data-role-id="${escapeHtml(r.id)}">
                    <td><code>${escapeHtml(r.code)}</code></td>
                    <td><strong>${escapeHtml(r.name)}</strong></td>
                    <td><span class="badge badge-info">${escapeHtml(DATA_SCOPE_LABEL[r.dataScope] || r.dataScope)}</span></td>
                    <td>${r.userCount}</td>
                    <td>${(r.permissions || []).length} 项</td>
                    <td style="max-width:280px;color:var(--text-secondary);">${escapeHtml(r.description)}</td>
                    <td>
                      ${
                        canEdit
                          ? `<div style="display:flex;gap:4px;">
                              <button type="button" class="btn btn-sm js-edit-role" data-id="${escapeHtml(r.id)}">配置权限</button>
                              <button type="button" class="btn btn-sm btn-danger js-del-role" data-id="${escapeHtml(r.id)}" ${
                                r.id === 'role-super' ? 'disabled' : ''
                              }>删除</button>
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
  `

  root.querySelector('#btn-add-role')?.addEventListener('click', () => openRoleModal(null))
  root.querySelectorAll('.js-edit-role').forEach((b) => {
    b.addEventListener('click', () => {
      const r = local.roles.find((x) => x.id === b.dataset.id)
      if (r) openRoleModal(r)
    })
  })
  root.querySelectorAll('.js-del-role').forEach((b) => {
    b.addEventListener('click', async () => {
      const r = local.roles.find((x) => x.id === b.dataset.id)
      if (!r) return
      try {
        await bridge.api(`/api/roles/${r.id}`, { method: 'DELETE' })
        showToast(`已删除角色「${r.name}」`, 'success')
        await loadRoles()
        renderRolesPage()
      } catch (err) {
        showToast(err.message, 'error')
      }
    })
  })
}

function openRoleModal(role) {
  const isEdit = Boolean(role)
  const permChecks = ALL_PERMISSIONS.map(
    (p) => `<label class="checkbox-item"><input type="checkbox" name="permissions" value="${p.key}" ${
      (role?.permissions || []).includes(p.key) ? 'checked' : ''
    } /> ${escapeHtml(p.label)}</label>`,
  ).join('')

  openModal(
    isEdit ? `配置角色权限 · ${role.name}` : '新增业务角色',
    `<div class="form-grid">
      <div class="form-field"><label>角色编码 *</label><input name="code" class="input" required ${isEdit ? 'disabled' : ''} value="${escapeHtml(
        role?.code || '',
      )}" placeholder="如 PARK_PATROL" /></div>
      <div class="form-field"><label>角色名称 *</label><input name="name" class="input" required value="${escapeHtml(role?.name || '')}" /></div>
      <div class="form-field full"><label>组织数据范围</label><select name="dataScope" class="select">
        <option value="all" ${role?.dataScope === 'all' ? 'selected' : ''}>全部组织</option>
        <option value="subtree" ${!role || role?.dataScope === 'subtree' ? 'selected' : ''}>本级及下级组织</option>
        <option value="self" ${role?.dataScope === 'self' ? 'selected' : ''}>仅本级组织</option>
      </select></div>
      <div class="form-field full"><label>角色说明</label><input name="description" class="input" value="${escapeHtml(
        role?.description || '',
      )}" /></div>
      <div class="form-field full"><label>功能权限集</label><div class="checkbox-grid">${permChecks}</div></div>
    </div>`,
    async (fd, form) => {
      const payload = Object.fromEntries(fd.entries())
      payload.permissions = [...form.querySelectorAll('input[name="permissions"]:checked')].map((i) => i.value)
      if (isEdit) {
        await bridge.api(`/api/roles/${role.id}`, { method: 'PUT', body: payload })
        showToast('角色权限已更新', 'success')
      } else {
        await bridge.api('/api/roles', { method: 'POST', body: payload })
        showToast('角色创建成功', 'success')
      }
      await loadRoles()
      renderRolesPage()
    },
  )
}
