import { randomBytes } from 'node:crypto'
import { getState } from './store.mjs'

// In-memory active sessions: token -> { token, userId, username, orgId, permissions, dataScope, createdAt, expiresAt }
const sessions = new Map()
const loginFailures = new Map()

export function clearSessions() {
  sessions.clear()
  loginFailures.clear()
}

export function getUserRoles(user, state = getState()) {
  const roleSet = new Set(user.roleIds || [])
  return state.roles.filter((r) => roleSet.has(r.id) && r.status === 'active')
}

export function computeUserAuthSnapshot(user, state = getState()) {
  const roles = getUserRoles(user, state)
  const permSet = new Set()
  let dataScope = 'self'
  for (const r of roles) {
    for (const p of r.permissions || []) permSet.add(p)
    if (r.dataScope === 'all') dataScope = 'all'
    else if (r.dataScope === 'subtree' && dataScope !== 'all') dataScope = 'subtree'
  }
  return {
    roles,
    permissions: [...permSet],
    dataScope,
  }
}

export function createSession(user) {
  const state = getState()
  const snap = computeUserAuthSnapshot(user, state)
  const token = 'ss_' + randomBytes(24).toString('hex')
  const timeoutMs = (Number(state.config.sessionTimeoutMinutes) || 60) * 60000
  const session = {
    token,
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    orgId: user.orgId,
    dataScope: snap.dataScope,
    permissions: snap.permissions,
    roleNames: snap.roles.map((r) => r.name),
    createdAt: Date.now(),
    expiresAt: Date.now() + timeoutMs,
  }
  sessions.set(token, session)
  return session
}

export function revokeSession(token) {
  sessions.delete(token)
}

export function recordLoginFailure(username) {
  const count = (loginFailures.get(username) || 0) + 1
  loginFailures.set(username, count)
  return count
}

export function clearLoginFailures(username) {
  loginFailures.delete(username)
}

export function getLoginFailures(username) {
  return loginFailures.get(username) || 0
}

export function authenticateRequest(req) {
  const authHeader = req.headers.authorization || ''
  let token = ''
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim()
  } else {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      token = url.searchParams.get('token') || ''
    } catch {
      token = ''
    }
  }
  if (!token) return null
  const session = sessions.get(token)
  if (!session) return null
  if (Date.now() > session.expiresAt) {
    sessions.delete(token)
    return null
  }
  return session
}

export function hasPermission(session, perm) {
  return Boolean(session && Array.isArray(session.permissions) && session.permissions.includes(perm))
}

export function getDescendantOrgIds(rootOrgId, orgs) {
  const result = new Set([rootOrgId])
  let added = true
  while (added) {
    added = false
    for (const o of orgs) {
      if (o.parentId && result.has(o.parentId) && !result.has(o.id)) {
        result.add(o.id)
        added = true
      }
    }
  }
  return result
}

export function canAccessOrg(session, targetOrgId, state = getState()) {
  if (!session) return false
  if (session.dataScope === 'all') return true
  if (!targetOrgId) return false
  if (session.dataScope === 'subtree') {
    return targetOrgId === session.orgId || targetOrgId.startsWith(session.orgId)
  }
  return targetOrgId === session.orgId
}
