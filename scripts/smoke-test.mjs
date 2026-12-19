import assert from 'node:assert/strict'
import { PORTS, startAllServers } from '../server/index.mjs'

async function req(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

async function main() {
  // Check if servers are already running; if not, boot ephemeral instance
  let startedServers = null
  try {
    const h = await fetch(`http://127.0.0.1:${PORTS.shell}/api/health`)
    if (!h.ok) throw new Error('not running')
  } catch {
    startedServers = await startAllServers()
  }

  try {
    // 1. Verify all 5 micro-frontend ports serve HTML
    for (const [name, port] of Object.entries(PORTS)) {
      const r = await fetch(`http://127.0.0.1:${port}/`)
      assert.equal(r.status, 200, `${name} port ${port} should return 200`)
      const html = await r.text()
      assert.ok(html.includes('<!DOCTYPE html>'), `${name} should return HTML`)
    }
    const playerRes = await fetch(`http://127.0.0.1:${PORTS.device}/player.html`)
    assert.equal(playerRes.status, 200, 'nested video player should return 200')

    // 2. Reset state
    const resetRes = await req(`http://127.0.0.1:${PORTS.shell}/api/test/reset`, { method: 'POST', body: {} })
    assert.equal(resetRes.status, 200)

    // 3. Login admin & verify expiry reminders exist
    const adminLogin = await req(`http://127.0.0.1:${PORTS.shell}/api/auth/login`, {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@2026' },
    })
    assert.equal(adminLogin.status, 200)
    assert.ok(adminLogin.json.token)
    assert.ok(adminLogin.json.reminders.length >= 2, 'should include license & access-group expiry reminders')
    const adminHeaders = { Authorization: `Bearer ${adminLogin.json.token}` }

    // 4. Disabled user cannot login
    const disLogin = await req(`http://127.0.0.1:${PORTS.shell}/api/auth/login`, {
      method: 'POST',
      body: { username: 'disabled_user', password: 'Disabled@2026' },
    })
    assert.equal(disLogin.status, 403)

    // 5. Verify core endpoints across all modules
    const orgs = await req(`http://127.0.0.1:${PORTS.shell}/api/orgs`, { headers: adminHeaders })
    assert.equal(orgs.status, 200)
    assert.equal(orgs.json.items.length, 11)

    const mapData = await req(`http://127.0.0.1:${PORTS.shell}/api/map/overview?floor=all`, { headers: adminHeaders })
    assert.equal(mapData.status, 200)
    assert.equal(mapData.json.accessDevices.length, 6)
    assert.equal(mapData.json.videoDevices.length, 6)

    // 6. Locked door remote-open is properly rejected
    const lockedOpen = await req(`http://127.0.0.1:${PORTS.shell}/api/access-devices/ac-4/open`, {
      method: 'POST',
      headers: adminHeaders,
      body: {},
    })
    assert.equal(lockedOpen.status, 400)

    // 7. Alarm trigger & handle works
    const trig = await req(`http://127.0.0.1:${PORTS.shell}/api/alarms/trigger`, {
      method: 'POST',
      headers: adminHeaders,
      body: { templateIndex: 0 },
    })
    assert.equal(trig.status, 201)
    const handle = await req(`http://127.0.0.1:${PORTS.shell}/api/alarms/${trig.json.item.id}/handle`, {
      method: 'POST',
      headers: adminHeaders,
      body: { note: 'smoke verified' },
    })
    assert.equal(handle.status, 200)

    // Restore clean seed state
    await req(`http://127.0.0.1:${PORTS.shell}/api/test/reset`, { method: 'POST', body: {} })
    console.log('[Smoke Test] All 5 micro-apps, auth, reminders, devices, map, and alarms passed!')
  } finally {
    if (startedServers) {
      for (const s of startedServers) s.close()
      process.exit(0)
    }
  }
}

main().catch((err) => {
  console.error('[Smoke Test] FAILED:', err)
  process.exit(1)
})
