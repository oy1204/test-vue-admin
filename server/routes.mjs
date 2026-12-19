import {
  addAudit,
  broadcastEvent,
  emitSimulatedAlarm,
  getState,
  persistState,
  registerSseClient,
  resetState,
} from './store.mjs'
import {
  authenticateRequest,
  canAccessOrg,
  clearLoginFailures,
  clearSessions,
  computeUserAuthSnapshot,
  createSession,
  getDescendantOrgIds,
  getLoginFailures,
  hasPermission,
  recordLoginFailure,
  revokeSession,
} from './auth.mjs'

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'))
      }
    })
    req.on('end', () => {
      if (!raw.trim()) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function todayStr() {
  return new Date().toISOString().slice(0, 10)
}

function daysBetween(fromDateStr, toDateStr) {
  const a = new Date(fromDateStr + 'T00:00:00Z').getTime()
  const b = new Date(toDateStr + 'T00:00:00Z').getTime()
  return Math.round((b - a) / 86400000)
}

function computeReminders(state, user) {
  const today = todayStr()
  const warnDays = Number(state.config.expiryWarningDays) || 7
  const items = []

  if (state.config.expiryReminderEnabled) {
    const licDays = daysBetween(today, state.config.licenseExpireAt)
    if (licDays <= warnDays) {
      items.push({
        id: 'rem-license',
        category: 'license',
        severity: licDays <= 2 ? 'critical' : 'warning',
        title: '系统企业安防授权即将到期',
        detail: `当前许可证将于 ${state.config.licenseExpireAt} 到期（剩余 ${licDays} 天），到期后将限制设备新增与远程控制。`,
        expireAt: state.config.licenseExpireAt,
        targetApp: 'config',
        targetTab: 'system-config',
      })
    }

    if (user && user.expireAt) {
      const userDays = daysBetween(today, user.expireAt)
      if (userDays <= warnDays) {
        items.push({
          id: 'rem-user-' + user.id,
          category: 'account',
          severity: userDays <= 3 ? 'critical' : 'warning',
          title: '当前账号权限即将到期',
          detail: `账号 ${user.username} 授权有效期至 ${user.expireAt}（剩余 ${userDays} 天），请及时联系管理员续期。`,
          expireAt: user.expireAt,
          targetApp: 'iam',
          targetTab: 'users',
        })
      }
    }

    for (const grp of state.accessGroups) {
      if (grp.status !== 'active') continue
      const gDays = daysBetween(today, grp.endDate)
      if (gDays >= 0 && gDays <= warnDays) {
        items.push({
          id: 'rem-ag-' + grp.id,
          category: 'access-group',
          severity: gDays <= 1 ? 'critical' : 'warning',
          title: `门禁权限组「${grp.name}」即将到期`,
          detail: `该权限组将于 ${grp.endDate} 失效（剩余 ${gDays} 天），涉及 ${grp.personnelIds.length} 名人员。`,
          expireAt: grp.endDate,
          targetApp: 'device',
          targetTab: 'access-groups',
        })
      }
    }
  }
  return items
}

function sanitizeUser(u, state) {
  const org = state.orgs.find((o) => o.id === u.orgId)
  const roles = state.roles.filter((r) => (u.roleIds || []).includes(r.id))
  const person = state.personnel.find((p) => p.id === u.personnelId)
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    personnelId: u.personnelId,
    personName: person ? person.name : '',
    orgId: u.orgId,
    orgName: org ? org.name : '',
    roleIds: u.roleIds,
    roleNames: roles.map((r) => r.name),
    status: u.status,
    expireAt: u.expireAt,
    lastLoginAt: u.lastLoginAt,
  }
}

export async function handleApiRequest(req, res, url) {
  const path = url.pathname
  const method = req.method

  // Health & test reset endpoints
  if (method === 'GET' && path === '/api/health') {
    const state = getState()
    return sendJson(res, 200, {
      ok: true,
      platform: state.config.platformName,
      version: '1.0.0',
      seededAt: state.meta.seededAt,
    })
  }

  if (method === 'POST' && path === '/api/test/reset') {
    const fresh = resetState()
    clearSessions()
    return sendJson(res, 200, { ok: true, seededAt: fresh.meta.seededAt })
  }

  // Login endpoint
  if (method === 'POST' && path === '/api/auth/login') {
    let body
    try {
      body = await readBody(req)
    } catch (err) {
      return sendJson(res, 400, { error: err.message })
    }
    const username = String(body.username || '').trim()
    const password = String(body.password || '')
    if (!username || !password) {
      return sendJson(res, 400, { error: '请输入用户名和密码' })
    }

    const state = getState()
    const maxFails = Number(state.config.maxLoginFailures) || 5
    if (getLoginFailures(username) >= maxFails) {
      return sendJson(res, 423, { error: `账号连续登录失败超过 ${maxFails} 次，已临时锁定` })
    }

    const user = state.users.find((u) => u.username === username)
    if (!user || user.passwordHash !== password) {
      const fails = recordLoginFailure(username)
      return sendJson(res, 401, { error: `用户名或密码错误（已失败 ${fails}/${maxFails} 次）` })
    }
    if (user.status !== 'active') {
      return sendJson(res, 403, { error: '该账号已被停用，无法登录系统' })
    }
    if (user.expireAt && user.expireAt < todayStr()) {
      return sendJson(res, 403, { error: `该账号授权已于 ${user.expireAt} 过期` })
    }

    clearLoginFailures(username)
    user.lastLoginAt = new Date().toISOString().replace('T', ' ').slice(0, 19)
    persistState()

    const session = createSession(user)
    addAudit(user.username, '身份认证', '用户登录', `账号 ${user.username} 登录星盾门户`)
    const unreadAlarms = state.alarms.filter((a) => a.status === 'unhandled' && canAccessOrg(session, a.orgId, state)).length
    return sendJson(res, 200, {
      token: session.token,
      user: {
        ...sanitizeUser(user, state),
        permissions: session.permissions,
        dataScope: session.dataScope,
      },
      reminders: computeReminders(state, user),
      config: state.config,
      unreadAlarms,
    })
  }

  // Authenticated routes
  const session = authenticateRequest(req)
  if (!session) {
    return sendJson(res, 401, { error: '未登录或会话已失效，请重新登录' })
  }
  const state = getState()

  if (method === 'POST' && path === '/api/auth/logout') {
    revokeSession(session.token)
    addAudit(session.username, '身份认证', '退出登录', `账号 ${session.username} 主动退出`)
    return sendJson(res, 200, { ok: true })
  }

  if (method === 'GET' && path === '/api/auth/me') {
    const user = state.users.find((u) => u.id === session.userId)
    const unreadAlarms = state.alarms.filter((a) => a.status === 'unhandled' && canAccessOrg(session, a.orgId, state)).length
    return sendJson(res, 200, {
      user: user
        ? {
            ...sanitizeUser(user, state),
            permissions: session.permissions,
            dataScope: session.dataScope,
          }
        : null,
      reminders: computeReminders(state, user),
      config: state.config,
      unreadAlarms,
    })
  }

  if (method === 'GET' && path === '/api/heartbeat') {
    const unreadAlarms = state.alarms.filter((a) => a.status === 'unhandled' && canAccessOrg(session, a.orgId, state)).length
    return sendJson(res, 200, {
      ok: true,
      serverTime: new Date().toISOString(),
      unreadAlarms,
      config: {
        platformName: state.config.platformName,
        alarmPushEnabled: state.config.alarmPushEnabled,
        criticalPopupEnabled: state.config.criticalPopupEnabled,
        licenseExpireAt: state.config.licenseExpireAt,
      },
    })
  }

  // SSE real-time alarm stream
  if (method === 'GET' && path === '/api/alarms/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    res.write('retry: 3000\n\n')
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, user: session.username })}\n\n`)
    registerSseClient(res)
    return
  }

  // ---- Organizations ----
  if (path === '/api/orgs' && method === 'GET') {
    if (!hasPermission(session, 'org:view')) return sendJson(res, 403, { error: '无组织架构查看权限' })
    const list = state.orgs
      .filter((o) => canAccessOrg(session, o.id, state))
      .sort((a, b) => a.level - b.level || a.sort - b.sort)
    return sendJson(res, 200, { items: list })
  }

  if (path === '/api/orgs' && method === 'POST') {
    if (!hasPermission(session, 'org:edit')) return sendJson(res, 403, { error: '无组织编辑权限' })
    const body = await readBody(req)
    const name = String(body.name || '').trim()
    const code = String(body.code || '').trim().toUpperCase()
    const parentId = body.parentId ? String(body.parentId) : null
    if (!name || !code) return sendJson(res, 400, { error: '组织名称和编码不能为空' })
    if (state.orgs.some((o) => o.code === code)) return sendJson(res, 400, { error: '组织编码已存在' })
    let level = 1
    if (parentId) {
      const parent = state.orgs.find((o) => o.id === parentId)
      if (!parent) return sendJson(res, 400, { error: '上级组织不存在' })
      if (!canAccessOrg(session, parent.id, state)) return sendJson(res, 403, { error: '无权在该组织下新建子组织' })
      level = parent.level + 1
    }
    const siblingCount = state.orgs.filter((o) => o.parentId === parentId).length
    const newId = parentId ? `${parentId}-${siblingCount + 1}` : `org-${Date.now()}`
    const org = {
      id: state.orgs.some((o) => o.id === newId) ? `${newId}-${Date.now() % 1000}` : newId,
      parentId,
      name,
      code,
      level,
      sort: Number(body.sort) || siblingCount + 1,
      leader: String(body.leader || '').trim(),
      phone: String(body.phone || '').trim(),
    }
    state.orgs.push(org)
    persistState()
    addAudit(session.username, '组织架构', '新增组织', `新增组织 ${org.name} (${org.code})`)
    return sendJson(res, 201, { item: org })
  }

  const orgMatch = path.match(/^\/api\/orgs\/([^/]+)$/)
  if (orgMatch && method === 'PUT') {
    if (!hasPermission(session, 'org:edit')) return sendJson(res, 403, { error: '无组织编辑权限' })
    const org = state.orgs.find((o) => o.id === orgMatch[1])
    if (!org) return sendJson(res, 404, { error: '组织不存在' })
    if (!canAccessOrg(session, org.id, state)) return sendJson(res, 403, { error: '无权修改该组织' })
    const body = await readBody(req)
    if (body.name !== undefined) org.name = String(body.name).trim() || org.name
    if (body.leader !== undefined) org.leader = String(body.leader).trim()
    if (body.phone !== undefined) org.phone = String(body.phone).trim()
    if (body.sort !== undefined) org.sort = Number(body.sort) || org.sort
    persistState()
    addAudit(session.username, '组织架构', '编辑组织', `更新组织 ${org.name}`)
    return sendJson(res, 200, { item: org })
  }

  if (orgMatch && method === 'DELETE') {
    if (!hasPermission(session, 'org:edit')) return sendJson(res, 403, { error: '无组织删除权限' })
    const org = state.orgs.find((o) => o.id === orgMatch[1])
    if (!org) return sendJson(res, 404, { error: '组织不存在' })
    if (!org.parentId) return sendJson(res, 400, { error: '禁止删除根节点组织' })
    if (state.orgs.some((o) => o.parentId === org.id)) {
      return sendJson(res, 400, { error: '该组织下存在子组织，请先移除子组织' })
    }
    if (state.personnel.some((p) => p.orgId === org.id)) {
      return sendJson(res, 400, { error: '该组织下仍有人员档案，禁止删除' })
    }
    if (state.accessDevices.some((d) => d.orgId === org.id) || state.videoDevices.some((d) => d.orgId === org.id)) {
      return sendJson(res, 400, { error: '该组织下仍有绑定设备，禁止删除' })
    }
    state.orgs = state.orgs.filter((o) => o.id !== org.id)
    persistState()
    addAudit(session.username, '组织架构', '删除组织', `删除组织 ${org.name}`)
    return sendJson(res, 200, { ok: true })
  }

  // ---- Personnel ----
  if (path === '/api/personnel' && method === 'GET') {
    if (!hasPermission(session, 'personnel:view')) return sendJson(res, 403, { error: '无人员查看权限' })
    const orgId = url.searchParams.get('orgId') || ''
    const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
    const status = url.searchParams.get('status') || ''

    const subOrgSet = orgId ? getDescendantOrgIds(orgId, state.orgs) : null
    const items = state.personnel
      .filter((p) => canAccessOrg(session, p.orgId, state))
      .filter((p) => (!subOrgSet ? true : subOrgSet.has(p.orgId)))
      .filter((p) => (!status ? true : p.status === status))
      .filter((p) => {
        if (!keyword) return true
        return (
          p.name.toLowerCase().includes(keyword) ||
          p.empNo.toLowerCase().includes(keyword) ||
          p.phone.includes(keyword) ||
          p.cardNo.toLowerCase().includes(keyword)
        )
      })
      .map((p) => ({
        ...p,
        orgName: state.orgs.find((o) => o.id === p.orgId)?.name || '',
      }))
    return sendJson(res, 200, { items, total: items.length })
  }

  if (path === '/api/personnel' && method === 'POST') {
    if (!hasPermission(session, 'personnel:edit')) return sendJson(res, 403, { error: '无人员编辑权限' })
    const body = await readBody(req)
    const empNo = String(body.empNo || '').trim().toUpperCase()
    const name = String(body.name || '').trim()
    const orgId = String(body.orgId || '').trim()
    if (!empNo || !name || !orgId) return sendJson(res, 400, { error: '工号、姓名、所属组织为必填项' })
    if (!canAccessOrg(session, orgId, state)) return sendJson(res, 403, { error: '无权向该组织新增人员' })
    if (state.personnel.some((p) => p.empNo === empNo)) return sendJson(res, 400, { error: '工号已存在' })
    const cardNo = String(body.cardNo || '').trim() || `CARD-${Date.now().toString().slice(-6)}`
    if (state.personnel.some((p) => p.cardNo === cardNo)) return sendJson(res, 400, { error: '门禁卡号已存在' })
    const person = {
      id: 'per-' + Date.now(),
      empNo,
      name,
      phone: String(body.phone || '').trim(),
      cardNo,
      faceStatus: body.faceStatus || 'pending',
      orgId,
      title: String(body.title || '').trim(),
      status: body.status || 'active',
      validFrom: body.validFrom || todayStr(),
      validTo: body.validTo || '2027-12-31',
    }
    state.personnel.unshift(person)
    persistState()
    addAudit(session.username, '人员档案', '新增人员', `新增人员 ${person.name} (${person.empNo})`)
    return sendJson(res, 201, { item: person })
  }

  const perMatch = path.match(/^\/api\/personnel\/([^/]+)$/)
  if (perMatch && method === 'PUT') {
    if (!hasPermission(session, 'personnel:edit')) return sendJson(res, 403, { error: '无人员编辑权限' })
    const person = state.personnel.find((p) => p.id === perMatch[1])
    if (!person) return sendJson(res, 404, { error: '人员不存在' })
    if (!canAccessOrg(session, person.orgId, state)) return sendJson(res, 403, { error: '无权修改该人员' })
    const body = await readBody(req)
    for (const k of ['name', 'phone', 'cardNo', 'faceStatus', 'orgId', 'title', 'status', 'validFrom', 'validTo']) {
      if (body[k] !== undefined) person[k] = body[k]
    }
    persistState()
    addAudit(session.username, '人员档案', '更新人员', `更新人员 ${person.name} 状态=${person.status}`)
    return sendJson(res, 200, { item: person })
  }

  if (perMatch && method === 'DELETE') {
    if (!hasPermission(session, 'personnel:edit')) return sendJson(res, 403, { error: '无人员删除权限' })
    const person = state.personnel.find((p) => p.id === perMatch[1])
    if (!person) return sendJson(res, 404, { error: '人员不存在' })
    if (!canAccessOrg(session, person.orgId, state)) return sendJson(res, 403, { error: '无权删除该人员' })
    state.personnel = state.personnel.filter((p) => p.id !== person.id)
    for (const g of state.accessGroups) {
      g.personnelIds = g.personnelIds.filter((id) => id !== person.id)
    }
    persistState()
    addAudit(session.username, '人员档案', '删除人员', `删除人员 ${person.name}`)
    return sendJson(res, 200, { ok: true })
  }

  // ---- Users ----
  if (path === '/api/users' && method === 'GET') {
    if (!hasPermission(session, 'user:view')) return sendJson(res, 403, { error: '无用户查看权限' })
    const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
    const status = url.searchParams.get('status') || ''
    const items = state.users
      .filter((u) => canAccessOrg(session, u.orgId, state))
      .filter((u) => (!status ? true : u.status === status))
      .filter((u) => {
        if (!keyword) return true
        return u.username.toLowerCase().includes(keyword) || u.displayName.toLowerCase().includes(keyword)
      })
      .map((u) => sanitizeUser(u, state))
    return sendJson(res, 200, { items, total: items.length })
  }

  if (path === '/api/users' && method === 'POST') {
    if (!hasPermission(session, 'user:edit')) return sendJson(res, 403, { error: '无用户编辑权限' })
    const body = await readBody(req)
    const username = String(body.username || '').trim()
    const password = String(body.password || '')
    const minLen = Number(state.config.passwordMinLength) || 8
    if (!username || password.length < minLen) {
      return sendJson(res, 400, { error: `用户名不能为空且密码长度至少 ${minLen} 位` })
    }
    if (state.users.some((u) => u.username === username)) {
      return sendJson(res, 400, { error: '登录用户名已存在' })
    }
    const user = {
      id: 'usr-' + Date.now(),
      username,
      passwordHash: password,
      displayName: String(body.displayName || username).trim(),
      personnelId: body.personnelId || '',
      orgId: body.orgId || 'org-1',
      roleIds: Array.isArray(body.roleIds) && body.roleIds.length ? body.roleIds : ['role-guard'],
      status: body.status || 'active',
      expireAt: body.expireAt || '2027-12-31',
      lastLoginAt: '',
    }
    state.users.push(user)
    persistState()
    addAudit(session.username, '用户管理', '新增用户', `新增登录账号 ${user.username}`)
    return sendJson(res, 201, { item: sanitizeUser(user, state) })
  }

  const userMatch = path.match(/^\/api\/users\/([^/]+)$/)
  if (userMatch && method === 'PUT') {
    if (!hasPermission(session, 'user:edit')) return sendJson(res, 403, { error: '无用户编辑权限' })
    const user = state.users.find((u) => u.id === userMatch[1])
    if (!user) return sendJson(res, 404, { error: '用户不存在' })
    const body = await readBody(req)
    if (user.username === 'admin' && body.status === 'disabled') {
      return sendJson(res, 400, { error: '不允许停用内置超级管理员账号' })
    }
    for (const k of ['displayName', 'personnelId', 'orgId', 'roleIds', 'status', 'expireAt']) {
      if (body[k] !== undefined) user[k] = body[k]
    }
    persistState()
    addAudit(session.username, '用户管理', '编辑用户', `更新账号 ${user.username} 状态=${user.status}`)
    return sendJson(res, 200, { item: sanitizeUser(user, state) })
  }

  const userResetPwdMatch = path.match(/^\/api\/users\/([^/]+)\/reset-password$/)
  if (userResetPwdMatch && method === 'POST') {
    if (!hasPermission(session, 'user:edit')) return sendJson(res, 403, { error: '无用户编辑权限' })
    const user = state.users.find((u) => u.id === userResetPwdMatch[1])
    if (!user) return sendJson(res, 404, { error: '用户不存在' })
    const body = await readBody(req)
    const nextPwd = String(body.password || 'Star@2026')
    if (nextPwd.length < (Number(state.config.passwordMinLength) || 8)) {
      return sendJson(res, 400, { error: '新密码长度不符合安全策略' })
    }
    user.passwordHash = nextPwd
    clearLoginFailures(user.username)
    persistState()
    addAudit(session.username, '用户管理', '重置密码', `重置账号 ${user.username} 登录密码`)
    return sendJson(res, 200, { ok: true })
  }

  // ---- Roles ----
  if (path === '/api/roles' && method === 'GET') {
    if (!hasPermission(session, 'role:view')) return sendJson(res, 403, { error: '无角色查看权限' })
    const items = state.roles.map((r) => ({
      ...r,
      userCount: state.users.filter((u) => (u.roleIds || []).includes(r.id)).length,
    }))
    return sendJson(res, 200, { items })
  }

  if (path === '/api/roles' && method === 'POST') {
    if (!hasPermission(session, 'role:edit')) return sendJson(res, 403, { error: '无角色编辑权限' })
    const body = await readBody(req)
    const code = String(body.code || '').trim().toUpperCase()
    const name = String(body.name || '').trim()
    if (!code || !name) return sendJson(res, 400, { error: '角色名称和编码不能为空' })
    if (state.roles.some((r) => r.code === code)) return sendJson(res, 400, { error: '角色编码已存在' })
    const role = {
      id: 'role-' + Date.now(),
      code,
      name,
      dataScope: body.dataScope || 'subtree',
      status: body.status || 'active',
      description: String(body.description || '').trim(),
      permissions: Array.isArray(body.permissions) ? body.permissions : ['org:view', 'personnel:view'],
    }
    state.roles.push(role)
    persistState()
    addAudit(session.username, '角色权限', '新增角色', `新增角色 ${role.name} (${role.code})`)
    return sendJson(res, 201, { item: role })
  }

  const roleMatch = path.match(/^\/api\/roles\/([^/]+)$/)
  if (roleMatch && method === 'PUT') {
    if (!hasPermission(session, 'role:edit')) return sendJson(res, 403, { error: '无角色编辑权限' })
    const role = state.roles.find((r) => r.id === roleMatch[1])
    if (!role) return sendJson(res, 404, { error: '角色不存在' })
    const body = await readBody(req)
    for (const k of ['name', 'dataScope', 'status', 'description', 'permissions']) {
      if (body[k] !== undefined) role[k] = body[k]
    }
    persistState()
    addAudit(session.username, '角色权限', '更新角色', `更新角色 ${role.name}`)
    return sendJson(res, 200, { item: role })
  }

  if (roleMatch && method === 'DELETE') {
    if (!hasPermission(session, 'role:edit')) return sendJson(res, 403, { error: '无角色删除权限' })
    const role = state.roles.find((r) => r.id === roleMatch[1])
    if (!role) return sendJson(res, 404, { error: '角色不存在' })
    if (role.id === 'role-super') return sendJson(res, 400, { error: '禁止删除超级管理员内置角色' })
    state.roles = state.roles.filter((r) => r.id !== role.id)
    persistState()
    addAudit(session.username, '角色权限', '删除角色', `删除角色 ${role.name}`)
    return sendJson(res, 200, { ok: true })
  }

  // ---- Access Devices ----
  if (path === '/api/access-devices' && method === 'GET') {
    if (!hasPermission(session, 'access:view')) return sendJson(res, 403, { error: '无门禁设备查看权限' })
    const orgId = url.searchParams.get('orgId') || ''
    const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
    const status = url.searchParams.get('status') || ''
    const floor = url.searchParams.get('floor') || ''
    const subOrgSet = orgId ? getDescendantOrgIds(orgId, state.orgs) : null
    const items = state.accessDevices
      .filter((d) => canAccessOrg(session, d.orgId, state))
      .filter((d) => (!subOrgSet ? true : subOrgSet.has(d.orgId)))
      .filter((d) => (!status ? true : d.status === status))
      .filter((d) => (!floor ? true : d.floor === floor))
      .filter((d) => {
        if (!keyword) return true
        return (
          d.name.toLowerCase().includes(keyword) ||
          d.code.toLowerCase().includes(keyword) ||
          d.ip.includes(keyword) ||
          d.location.toLowerCase().includes(keyword)
        )
      })
      .map((d) => ({
        ...d,
        orgName: state.orgs.find((o) => o.id === d.orgId)?.name || '',
      }))
    return sendJson(res, 200, { items, total: items.length })
  }

  if (path === '/api/access-devices' && method === 'POST') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无门禁设备编辑权限' })
    const body = await readBody(req)
    const code = String(body.code || '').trim().toUpperCase()
    const name = String(body.name || '').trim()
    const orgId = String(body.orgId || 'org-1-1').trim()
    if (!code || !name) return sendJson(res, 400, { error: '设备编号和名称不能为空' })
    if (state.accessDevices.some((d) => d.code === code)) return sendJson(res, 400, { error: '门禁编号已存在' })
    const dev = {
      id: 'ac-' + Date.now(),
      code,
      name,
      orgId,
      floor: body.floor || 'campus',
      location: String(body.location || '').trim() || '未标注位置',
      ip: String(body.ip || '10.20.11.200').trim(),
      firmware: String(body.firmware || 'v4.3.0').trim(),
      status: body.status || 'online',
      doorMode: body.doorMode || 'normal',
      x: Number(body.x) || 400,
      y: Number(body.y) || 260,
      linkedCameraId: body.linkedCameraId || 'cam-1',
      lastOpenAt: '',
    }
    state.accessDevices.unshift(dev)
    persistState()
    addAudit(session.username, '门禁设备', '新增设备', `新增门禁 ${dev.name} (${dev.code})`)
    return sendJson(res, 201, { item: dev })
  }

  const acMatch = path.match(/^\/api\/access-devices\/([^/]+)$/)
  if (acMatch && method === 'PUT') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无门禁设备编辑权限' })
    const dev = state.accessDevices.find((d) => d.id === acMatch[1])
    if (!dev) return sendJson(res, 404, { error: '门禁设备不存在' })
    if (!canAccessOrg(session, dev.orgId, state)) return sendJson(res, 403, { error: '无权修改该组织门禁设备' })
    const body = await readBody(req)
    for (const k of ['name', 'orgId', 'floor', 'location', 'ip', 'firmware', 'status', 'doorMode', 'x', 'y', 'linkedCameraId']) {
      if (body[k] !== undefined) dev[k] = body[k]
    }
    persistState()
    addAudit(session.username, '门禁设备', '编辑设备', `更新门禁 ${dev.name} 状态=${dev.status} 模式=${dev.doorMode}`)
    return sendJson(res, 200, { item: dev })
  }

  if (acMatch && method === 'DELETE') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无门禁设备删除权限' })
    const dev = state.accessDevices.find((d) => d.id === acMatch[1])
    if (!dev) return sendJson(res, 404, { error: '门禁设备不存在' })
    state.accessDevices = state.accessDevices.filter((d) => d.id !== dev.id)
    persistState()
    addAudit(session.username, '门禁设备', '删除设备', `删除门禁 ${dev.name}`)
    return sendJson(res, 200, { ok: true })
  }

  const acOpenMatch = path.match(/^\/api\/access-devices\/([^/]+)\/open$/)
  if (acOpenMatch && method === 'POST') {
    if (!hasPermission(session, 'access:control')) return sendJson(res, 403, { error: '无远程开门控制权限' })
    const dev = state.accessDevices.find((d) => d.id === acOpenMatch[1])
    if (!dev) return sendJson(res, 404, { error: '门禁设备不存在' })
    if (!canAccessOrg(session, dev.orgId, state)) return sendJson(res, 403, { error: '无权控制其他组织的门禁' })
    if (dev.doorMode === 'locked') {
      return sendJson(res, 400, { error: '门禁处于紧急锁死状态，请先解除锁定后再远程开门' })
    }
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    dev.lastOpenAt = now
    state.accessLogs.unshift({
      id: 'alog-' + Date.now(),
      time: now,
      deviceId: dev.id,
      deviceName: dev.name,
      personName: session.displayName,
      cardNo: 'REMOTE-CMD',
      method: '平台远程开门',
      result: 'granted',
      reason: `由操作员 ${session.username} 下发远程开门指令`,
    })
    persistState()
    addAudit(session.username, '门禁控制', '远程开门', `远程开启门禁 ${dev.name}`)
    return sendJson(res, 200, { ok: true, message: `已向 ${dev.name} 下发远程开门指令`, lastOpenAt: now })
  }

  const acModeMatch = path.match(/^\/api\/access-devices\/([^/]+)\/mode$/)
  if (acModeMatch && method === 'POST') {
    if (!hasPermission(session, 'access:control')) return sendJson(res, 403, { error: '无门禁控制权限' })
    const dev = state.accessDevices.find((d) => d.id === acModeMatch[1])
    if (!dev) return sendJson(res, 404, { error: '门禁设备不存在' })
    const body = await readBody(req)
    const mode = String(body.doorMode || '')
    if (!['normal', 'always_open', 'locked'].includes(mode)) {
      return sendJson(res, 400, { error: '无效的门禁模式' })
    }
    dev.doorMode = mode
    persistState()
    addAudit(session.username, '门禁控制', '切换模式', `将 ${dev.name} 模式切换为 ${mode}`)
    return sendJson(res, 200, { item: dev })
  }

  // ---- Access Groups & Simulation ----
  if (path === '/api/access-groups' && method === 'GET') {
    if (!hasPermission(session, 'access:view')) return sendJson(res, 403, { error: '无门禁权限组查看权限' })
    const items = state.accessGroups
      .filter((g) => canAccessOrg(session, g.orgId, state))
      .map((g) => ({
        ...g,
        orgName: state.orgs.find((o) => o.id === g.orgId)?.name || '',
        deviceNames: g.deviceIds.map((id) => state.accessDevices.find((d) => d.id === id)?.name || id),
        personnelNames: g.personnelIds.map((id) => state.personnel.find((p) => p.id === id)?.name || id),
      }))
    return sendJson(res, 200, { items })
  }

  if (path === '/api/access-groups' && method === 'POST') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无门禁权限组编辑权限' })
    const body = await readBody(req)
    const name = String(body.name || '').trim()
    if (!name) return sendJson(res, 400, { error: '权限组名称不能为空' })
    const grp = {
      id: 'ag-' + Date.now(),
      name,
      orgId: body.orgId || session.orgId,
      deviceIds: Array.isArray(body.deviceIds) ? body.deviceIds : [],
      personnelIds: Array.isArray(body.personnelIds) ? body.personnelIds : [],
      startDate: body.startDate || todayStr(),
      endDate: body.endDate || '2027-12-31',
      timeWindow: body.timeWindow || '08:00-20:00',
      syncStatus: 'pending',
      status: body.status || 'active',
    }
    state.accessGroups.unshift(grp)
    persistState()
    addAudit(session.username, '门禁权限组', '新增权限组', `新增门禁权限组 ${grp.name}`)
    return sendJson(res, 201, { item: grp })
  }

  const agMatch = path.match(/^\/api\/access-groups\/([^/]+)$/)
  if (agMatch && method === 'PUT') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无门禁权限组编辑权限' })
    const grp = state.accessGroups.find((g) => g.id === agMatch[1])
    if (!grp) return sendJson(res, 404, { error: '权限组不存在' })
    const body = await readBody(req)
    for (const k of ['name', 'orgId', 'deviceIds', 'personnelIds', 'startDate', 'endDate', 'timeWindow', 'status']) {
      if (body[k] !== undefined) grp[k] = body[k]
    }
    grp.syncStatus = 'pending'
    persistState()
    addAudit(session.username, '门禁权限组', '更新权限组', `更新权限组 ${grp.name}`)
    return sendJson(res, 200, { item: grp })
  }

  if (agMatch && method === 'DELETE') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无门禁权限组删除权限' })
    state.accessGroups = state.accessGroups.filter((g) => g.id !== agMatch[1])
    persistState()
    return sendJson(res, 200, { ok: true })
  }

  const agSyncMatch = path.match(/^\/api\/access-groups\/([^/]+)\/sync$/)
  if (agSyncMatch && method === 'POST') {
    if (!hasPermission(session, 'access:edit')) return sendJson(res, 403, { error: '无权限下发权限组' })
    const grp = state.accessGroups.find((g) => g.id === agSyncMatch[1])
    if (!grp) return sendJson(res, 404, { error: '权限组不存在' })
    grp.syncStatus = 'synced'
    persistState()
    addAudit(session.username, '门禁权限组', '下发同步', `已将权限组 ${grp.name} 下发至关联门禁`)
    return sendJson(res, 200, { item: grp })
  }

  if (path === '/api/access/simulate' && method === 'POST') {
    if (!hasPermission(session, 'access:view')) return sendJson(res, 403, { error: '无门禁校验权限' })
    const body = await readBody(req)
    const dev = state.accessDevices.find((d) => d.id === body.deviceId)
    if (!dev) return sendJson(res, 404, { error: '未找到目标门禁设备' })
    const person =
      state.personnel.find((p) => p.id === body.personnelId) ||
      state.personnel.find((p) => p.cardNo === String(body.cardNo || '').trim())
    const passDate = String(body.passDate || todayStr()).trim()
    const passTime = String(body.passTime || '10:00').trim()
    const methodLabel = String(body.method || '刷卡通行')

    let allowed = false
    let reason = ''
    let matchedGroup = null

    if (dev.status !== 'online') {
      reason = '门禁设备离线，无法响应通行验证'
    } else if (dev.doorMode === 'locked') {
      reason = '门禁处于紧急锁死状态，禁止刷卡通行'
    } else if (!person) {
      reason = '未识别到有效人员档案或门禁卡号'
    } else if (person.status !== 'active') {
      reason = '人员已离职，门禁权限已自动失效'
    } else if (passDate < person.validFrom || passDate > person.validTo) {
      reason = `不在人员档案有效期（${person.validFrom} ~ ${person.validTo}）内`
    } else {
      const candidateGroups = state.accessGroups.filter(
        (g) => g.status === 'active' && g.deviceIds.includes(dev.id) && g.personnelIds.includes(person.id),
      )
      if (!candidateGroups.length) {
        reason = '该人员未绑定包含此门禁的启用权限组'
      } else {
        for (const g of candidateGroups) {
          if (g.syncStatus !== 'synced') {
            reason = `权限组「${g.name}」尚未下发同步至设备`
            continue
          }
          const [winStart, winEnd] = String(g.timeWindow || '00:00-23:59').split('-')
          if (passDate < g.startDate || passDate >= g.endDate) {
            reason = `权限组「${g.name}」有效期（${g.startDate} ~ ${g.endDate}）未覆盖当前日期 ${passDate}`
            continue
          }
          if (passTime < winStart || passTime > winEnd) {
            reason = `当前时间 ${passTime} 不在允许通行时段（${g.timeWindow}）内`
            continue
          }
          allowed = true
          matchedGroup = g.name
          reason = `匹配权限组「${g.name}」，允许放行`
          break
        }
      }
    }

    const log = {
      id: 'alog-' + Date.now(),
      time: new Date().toISOString().replace('T', ' ').slice(0, 19),
      deviceId: dev.id,
      deviceName: dev.name,
      personName: person ? person.name : '未知人员',
      cardNo: person ? person.cardNo : String(body.cardNo || '-'),
      method: methodLabel,
      result: allowed ? 'granted' : 'denied',
      reason,
    }
    state.accessLogs.unshift(log)
    if (state.accessLogs.length > 150) state.accessLogs.length = 150
    persistState()
    return sendJson(res, 200, { allowed, reason, matchedGroup, log })
  }

  if (path === '/api/access/logs' && method === 'GET') {
    if (!hasPermission(session, 'access:view')) return sendJson(res, 403, { error: '无通行日志查看权限' })
    return sendJson(res, 200, { items: state.accessLogs.slice(0, 60) })
  }

  // ---- Video Devices ----
  if (path === '/api/video-devices' && method === 'GET') {
    if (!hasPermission(session, 'video:view')) return sendJson(res, 403, { error: '无视频设备查看权限' })
    const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
    const status = url.searchParams.get('status') || ''
    const items = state.videoDevices
      .filter((v) => canAccessOrg(session, v.orgId, state))
      .filter((v) => (!status ? true : v.status === status))
      .filter((v) => {
        if (!keyword) return true
        return v.name.toLowerCase().includes(keyword) || v.code.toLowerCase().includes(keyword) || v.ip.includes(keyword)
      })
      .map((v) => ({
        ...v,
        orgName: state.orgs.find((o) => o.id === v.orgId)?.name || '',
      }))
    return sendJson(res, 200, { items, total: items.length })
  }

  if (path === '/api/video-devices' && method === 'POST') {
    if (!hasPermission(session, 'video:edit')) return sendJson(res, 403, { error: '无视频设备编辑权限' })
    const body = await readBody(req)
    const code = String(body.code || '').trim().toUpperCase()
    const name = String(body.name || '').trim()
    if (!code || !name) return sendJson(res, 400, { error: '摄像机编号和名称不能为空' })
    if (state.videoDevices.some((v) => v.code === code)) return sendJson(res, 400, { error: '摄像机编号已存在' })
    const cam = {
      id: 'cam-' + Date.now(),
      code,
      name,
      orgId: body.orgId || 'org-1-1',
      floor: body.floor || 'campus',
      protocol: body.protocol || 'GB28181',
      channels: Number(body.channels) || 1,
      resolution: body.resolution || '1920x1080',
      ip: String(body.ip || '10.20.21.99').trim(),
      status: body.status || 'online',
      recording: body.recording !== false,
      x: Number(body.x) || 440,
      y: Number(body.y) || 290,
    }
    state.videoDevices.unshift(cam)
    persistState()
    addAudit(session.username, '视频监控', '新增摄像机', `新增视频设备 ${cam.name} (${cam.code})`)
    return sendJson(res, 201, { item: cam })
  }

  const camMatch = path.match(/^\/api\/video-devices\/([^/]+)$/)
  if (camMatch && method === 'PUT') {
    if (!hasPermission(session, 'video:edit')) return sendJson(res, 403, { error: '无视频设备编辑权限' })
    const cam = state.videoDevices.find((v) => v.id === camMatch[1])
    if (!cam) return sendJson(res, 404, { error: '视频设备不存在' })
    const body = await readBody(req)
    for (const k of ['name', 'orgId', 'floor', 'protocol', 'channels', 'resolution', 'ip', 'status', 'recording', 'x', 'y']) {
      if (body[k] !== undefined) cam[k] = body[k]
    }
    persistState()
    addAudit(session.username, '视频监控', '更新摄像机', `更新视频设备 ${cam.name}`)
    return sendJson(res, 200, { item: cam })
  }

  if (camMatch && method === 'DELETE') {
    if (!hasPermission(session, 'video:edit')) return sendJson(res, 403, { error: '无视频设备删除权限' })
    state.videoDevices = state.videoDevices.filter((v) => v.id !== camMatch[1])
    persistState()
    return sendJson(res, 200, { ok: true })
  }

  const camRecMatch = path.match(/^\/api\/video-devices\/([^/]+)\/recording$/)
  if (camRecMatch && method === 'POST') {
    if (!hasPermission(session, 'video:edit')) return sendJson(res, 403, { error: '无录像控制权限' })
    const cam = state.videoDevices.find((v) => v.id === camRecMatch[1])
    if (!cam) return sendJson(res, 404, { error: '视频设备不存在' })
    if (cam.status !== 'online') return sendJson(res, 400, { error: '离线设备无法开启录像' })
    const body = await readBody(req)
    cam.recording = typeof body.recording === 'boolean' ? body.recording : !cam.recording
    persistState()
    addAudit(session.username, '视频监控', cam.recording ? '开启录像' : '停止录像', `${cam.name}`)
    return sendJson(res, 200, { item: cam })
  }

  const camPtzMatch = path.match(/^\/api\/video-devices\/([^/]+)\/ptz$/)
  if (camPtzMatch && method === 'POST') {
    if (!hasPermission(session, 'video:preview')) return sendJson(res, 403, { error: '无视频预览与云台权限' })
    const cam = state.videoDevices.find((v) => v.id === camPtzMatch[1])
    if (!cam) return sendJson(res, 404, { error: '视频设备不存在' })
    const body = await readBody(req)
    const cmd = String(body.command || 'snapshot')
    addAudit(session.username, '视频云台', cmd === 'snapshot' ? '视频抓拍' : '云台控制', `${cam.name}: ${cmd}`)
    return sendJson(res, 200, { ok: true, command: cmd, cameraName: cam.name, capturedAt: new Date().toISOString() })
  }

  // ---- Map ----
  if (path === '/api/map/overview' && method === 'GET') {
    if (!hasPermission(session, 'map:view')) return sendJson(res, 403, { error: '无电子地图查看权限' })
    const floor = url.searchParams.get('floor') || ''
    const accessDevices = state.accessDevices
      .filter((d) => canAccessOrg(session, d.orgId, state))
      .filter((d) => (!floor || floor === 'all' ? true : d.floor === floor))
    const videoDevices = state.videoDevices
      .filter((v) => canAccessOrg(session, v.orgId, state))
      .filter((v) => (!floor || floor === 'all' ? true : v.floor === floor))
    const activeAlarms = state.alarms.filter(
      (a) => a.status === 'unhandled' && canAccessOrg(session, a.orgId, state),
    )
    return sendJson(res, 200, {
      floors: [
        { id: 'campus', name: '园区总览平面图' },
        { id: 'floor-a1', name: 'A栋研发楼平面图' },
        { id: 'floor-b2', name: 'B栋数据中心2F' },
      ],
      accessDevices,
      videoDevices,
      activeAlarms,
    })
  }

  if (path === '/api/map/pin' && method === 'PUT') {
    if (!hasPermission(session, 'map:edit')) return sendJson(res, 403, { error: '无地图点位编辑权限' })
    const body = await readBody(req)
    const list = body.kind === 'video' ? state.videoDevices : state.accessDevices
    const item = list.find((d) => d.id === body.id)
    if (!item) return sendJson(res, 404, { error: '未找到目标点位设备' })
    item.x = Math.max(40, Math.min(820, Math.round(Number(body.x) || item.x)))
    item.y = Math.max(40, Math.min(460, Math.round(Number(body.y) || item.y)))
    if (body.floor) item.floor = String(body.floor)
    persistState()
    addAudit(session.username, '电子地图', '调整点位', `移动 ${item.name} 至 (${item.x}, ${item.y})`)
    return sendJson(res, 200, { item })
  }

  // ---- Alarms ----
  if (path === '/api/alarms' && method === 'GET') {
    if (!hasPermission(session, 'alarm:view')) return sendJson(res, 403, { error: '无告警查看权限' })
    const status = url.searchParams.get('status') || ''
    const level = url.searchParams.get('level') || ''
    const items = state.alarms
      .filter((a) => canAccessOrg(session, a.orgId, state))
      .filter((a) => (!status ? true : a.status === status))
      .filter((a) => (!level ? true : a.level === level))
    return sendJson(res, 200, {
      items,
      unreadCount: items.filter((a) => a.status === 'unhandled').length,
    })
  }

  if (path === '/api/alarms/trigger' && method === 'POST') {
    const body = await readBody(req)
    const alarm = emitSimulatedAlarm(typeof body.templateIndex === 'number' ? body.templateIndex : undefined)
    return sendJson(res, 201, { item: alarm })
  }

  if (path === '/api/alarms/handle-all' && method === 'POST') {
    if (!hasPermission(session, 'alarm:handle')) return sendJson(res, 403, { error: '无告警处置权限' })
    const body = await readBody(req)
    const note = String(body.note || '值班员批量确认已处置')
    let count = 0
    for (const a of state.alarms) {
      if (a.status === 'unhandled' && canAccessOrg(session, a.orgId, state)) {
        a.status = 'handled'
        a.handledBy = session.username
        a.handledNote = note
        count += 1
      }
    }
    persistState()
    broadcastEvent('alarm-handled', { all: true, count })
    addAudit(session.username, '告警中心', '批量处置告警', `批量确认 ${count} 条告警`)
    return sendJson(res, 200, { ok: true, count })
  }

  const alarmHandleMatch = path.match(/^\/api\/alarms\/([^/]+)\/handle$/)
  if (alarmHandleMatch && method === 'POST') {
    if (!hasPermission(session, 'alarm:handle')) return sendJson(res, 403, { error: '无告警处置权限' })
    const alarm = state.alarms.find((a) => a.id === alarmHandleMatch[1])
    if (!alarm) return sendJson(res, 404, { error: '告警记录不存在' })
    const body = await readBody(req)
    alarm.status = 'handled'
    alarm.handledBy = session.username
    alarm.handledNote = String(body.note || '已核查并完成处置').trim()
    persistState()
    broadcastEvent('alarm-handled', { id: alarm.id })
    addAudit(session.username, '告警中心', '处置告警', `处置告警 ${alarm.type} (${alarm.deviceName})`)
    return sendJson(res, 200, { item: alarm })
  }

  // ---- System Config & Audit ----
  if (path === '/api/config' && method === 'GET') {
    if (!hasPermission(session, 'config:view')) return sendJson(res, 403, { error: '无系统配置查看权限' })
    return sendJson(res, 200, { config: state.config })
  }

  if (path === '/api/config' && method === 'PUT') {
    if (!hasPermission(session, 'config:edit')) return sendJson(res, 403, { error: '无系统配置修改权限' })
    const body = await readBody(req)
    const allowedKeys = [
      'platformName',
      'sessionTimeoutMinutes',
      'maxLoginFailures',
      'passwordMinLength',
      'licenseExpireAt',
      'expiryReminderEnabled',
      'expiryWarningDays',
      'alarmPushEnabled',
      'alarmPushIntervalSec',
      'criticalPopupEnabled',
      'alarmSoundEnabled',
      'autoSnapshotOnAlarm',
    ]
    for (const k of allowedKeys) {
      if (body[k] !== undefined) state.config[k] = body[k]
    }
    persistState()
    broadcastEvent('config-updated', state.config)
    addAudit(session.username, '系统配置', '保存系统参数', '更新平台基础、到期提醒与告警推送策略')
    return sendJson(res, 200, { config: state.config })
  }

  if (path === '/api/config/renew-license' && method === 'POST') {
    if (!hasPermission(session, 'config:edit')) return sendJson(res, 403, { error: '无许可证续期权限' })
    const body = await readBody(req)
    const days = Math.max(30, Number(body.extendDays) || 180)
    const nextDate = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
    state.config.licenseExpireAt = nextDate
    persistState()
    broadcastEvent('config-updated', state.config)
    addAudit(session.username, '系统配置', '许可证续期', `企业授权已续期至 ${nextDate}`)
    return sendJson(res, 200, { config: state.config, licenseExpireAt: nextDate })
  }

  if (path === '/api/audit' && method === 'GET') {
    if (!hasPermission(session, 'config:view') && !hasPermission(session, 'alarm:view')) {
      return sendJson(res, 403, { error: '无审计日志查看权限' })
    }
    return sendJson(res, 200, { items: state.auditLogs.slice(0, 80) })
  }

  return sendJson(res, 404, { error: `API 未找到: ${method} ${path}` })
}
