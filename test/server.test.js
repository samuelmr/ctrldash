import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createApp } from '../server/app.js'
import { loadConfig } from '../server/config.js'
import { createCipher, hashPassword, verifyPassword } from '../server/crypto.js'
import { assertPublicHost, normaliseCalendarUrl } from '../server/integrations.js'
import { fetchWeather, upcomingEvents } from '../server/widgets.js'
import { cleanDashboard } from '../server/dashboards.js'
import { LocationHub } from '../server/smartthings/hub.js'
import { EventForwarder } from '../server/forward.js'
import { TILE_CAPABILITIES } from '../server/smartthings/events.js'

const DEMO = 'demo-home'
let server
let base
let tmp
let store

before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctrldash-'))
    const config = loadConfig({ dataDir: tmp, fixtures: ['demo'], pollIntervalMs: 200, longPollMs: 1500 })
    const created = createApp(config)
    const app = created.app
    store = created.store
    await new Promise((resolve) => { server = app.listen(0, resolve) })
    base = `http://127.0.0.1:${server.address().port}`
})
after(() => {
    server.close()
    store.flush()
    clearTimeout(store.timer)
    fs.rmSync(tmp, { recursive: true, force: true })
})

// A tiny cookie-keeping client.
function client(root) {
    let cookie = ''
    return async (method, url, body, headers = {}) => {
        const res = await fetch((root || base) + url, {
            method,
            headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CtrlDash': '1' } : {}), ...headers },
            body: body ? JSON.stringify(body) : undefined,
            redirect: 'manual',
        })
        const set = res.headers.get('set-cookie')
        if (set) cookie = set.split(';')[0]
        const text = await res.text()
        let data = text
        try { data = JSON.parse(text) } catch { /* not json */ }
        return { status: res.status, data, headers: res.headers }
    }
}

test('passwords hash and verify', () => {
    const h = hashPassword('correct horse')
    assert.ok(verifyPassword('correct horse', h))
    assert.ok(!verifyPassword('wrong', h))
})

test('cipher round-trips and detects tampering', () => {
    const c = createCipher('k')
    const blob = c.encrypt({ a: 1 })
    assert.deepEqual(c.decrypt(blob), { a: 1 })
    const parts = blob.split(':')
    parts[3] = Buffer.from('x').toString('base64')
    assert.throws(() => c.decrypt(parts.join(':')))
})

test('sign-up, session, CSRF guard and login', async () => {
    const api = client()
    assert.equal((await api('GET', '/api/me')).data.user, null)
    assert.equal((await api('POST', '/api/signup', { username: 'ab', password: 'longenough' })).status, 400)
    assert.equal((await api('POST', '/api/signup', { username: 'alice', password: 'longenough' })).status, 200)
    assert.equal((await api('GET', '/api/me')).data.user.username, 'alice')
    assert.equal((await api('POST', '/api/signup', { username: 'Alice', password: 'longenough' })).status, 409)
    // Missing the custom header → refused
    const res = await fetch(base + '/api/logout', { method: 'POST' })
    assert.equal(res.status, 403)
    const other = client()
    assert.equal((await other('POST', '/api/login', { username: 'alice', password: 'nope' })).status, 401)
    assert.equal((await other('POST', '/api/login', { username: 'alice', password: 'longenough' })).status, 200)
})

test('trustProxy decides whether X-Forwarded-For is honoured', async (t) => {
    async function withApp(trustProxy, fn) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctrldash-'))
        const created = createApp(loadConfig({ dataDir: dir, fixtures: ['demo'], ...(trustProxy ? { trustProxy } : {}) }))
        const srv = await new Promise((resolve) => { const s = created.app.listen(0, () => resolve(s)) })
        try { await fn(`http://127.0.0.1:${srv.address().port}`) } finally {
            srv.close()
            created.store.flush()
            clearTimeout(created.store.timer)
            fs.rmSync(dir, { recursive: true, force: true })
        }
    }
    const attempt = (root, username, ip) => client(root)('POST', '/api/login', { username, password: 'wrong' }, { 'X-Forwarded-For': ip })
    await t.test('default: loopback proxy is trusted', () => withApp(null, async (root) => {
        for (let i = 0; i < 10; i++) assert.equal((await attempt(root, 'xff-trusted', '203.0.113.1')).status, 401)
        assert.equal((await attempt(root, 'xff-trusted', '203.0.113.1')).status, 429)
        assert.equal((await attempt(root, 'xff-trusted', '203.0.113.2')).status, 401)
    }))
    await t.test('other proxy: header is ignored', () => withApp('10.0.0.0/8', async (root) => {
        for (let i = 0; i < 10; i++) assert.equal((await attempt(root, 'xff-ignored', '203.0.113.1')).status, 401)
        assert.equal((await attempt(root, 'xff-ignored', '203.0.113.1')).status, 429)
        assert.equal((await attempt(root, 'xff-ignored', '203.0.113.2')).status, 429)
    }))
})

test('demo location: state, long-poll and commands', async () => {
    const api = client()
    await api('POST', '/api/signup', { username: 'bob', password: 'longenough' })
    assert.equal((await api('GET', `/api/locations/${DEMO}/state`)).status, 404)
    assert.equal((await api('POST', '/api/connections/fixture', { fixture: 'demo' })).status, 200)
    const s0 = (await api('GET', `/api/locations/${DEMO}/state?since=0`)).data
    assert.equal(s0.full, true)
    assert.equal(s0.location.name, 'Demo home')
    assert.ok(s0.devices.length > 10)
    assert.ok(s0.scenes.length > 0)
    const lamp = s0.devices.find((d) => d.label === 'Bedroom lamp')
    assert.equal(lamp.components.main.switch.switch.value, 'off')

    // Long-poll returns early when the command lands.
    const t0 = Date.now()
    const wait = api('GET', `/api/locations/${DEMO}/state?since=${s0.version}&epoch=${s0.epoch}&wait=1`)
    await new Promise((r) => setTimeout(r, 100))
    const cmd = await api('POST', `/api/locations/${DEMO}/devices/${lamp.deviceId}/commands`, {
        commands: [{ component: 'main', capability: 'switch', command: 'on' }],
    })
    assert.equal(cmd.status, 200)
    const s1 = (await wait).data
    assert.ok(Date.now() - t0 < 1400, 'long-poll should wake before its timeout')
    assert.equal(s1.full, false)
    assert.equal(s1.devices.find((d) => d.deviceId === lamp.deviceId).components.main.switch.switch.value, 'on')

    // Bad commands and unknown devices are rejected.
    assert.equal((await api('POST', `/api/locations/${DEMO}/devices/${lamp.deviceId}/commands`, { commands: [{ capability: 'x y', command: 'on' }] })).status, 400)
    assert.equal((await api('POST', `/api/locations/${DEMO}/devices/nope/commands`, { commands: [{ capability: 'switch', command: 'on' }] })).status, 404)
    // Offline device refuses
    const fridge = s0.devices.find((d) => !d.online)
    assert.equal((await api('POST', `/api/locations/${DEMO}/devices/${fridge.deviceId}/commands`, { commands: [{ capability: 'temperatureMeasurement', command: 'refresh' }] })).status, 409)
    // Scenes and modes
    assert.equal((await api('POST', `/api/locations/${DEMO}/scenes/${s0.scenes[0].sceneId}/execute`, {})).status, 200)
    assert.equal((await api('PUT', `/api/locations/${DEMO}/mode`, { modeId: s0.modes[1].id })).status, 200)
    const s2 = (await api('GET', `/api/locations/${DEMO}/state?since=0`)).data
    assert.equal(s2.mode.id, s0.modes[1].id)
    // A stale epoch gets a full snapshot
    assert.equal((await api('GET', `/api/locations/${DEMO}/state?since=5&epoch=old`)).data.full, true)
})

test('users cannot reach other users\' locations or dashboards', async () => {
    const a = client()
    const b = client()
    await a('POST', '/api/signup', { username: 'carol', password: 'longenough' })
    await b('POST', '/api/signup', { username: 'dave', password: 'longenough' })
    await a('POST', '/api/connections/fixture', { fixture: 'demo' })
    assert.equal((await b('GET', `/api/locations/${DEMO}/state`)).status, 404)
    assert.equal((await b('POST', `/api/locations/${DEMO}/devices/demo-living-room-lights/commands`, { commands: [{ capability: 'switch', command: 'on' }] })).status, 403)
    await a('PUT', '/api/dashboards/home', { name: 'Home', columns: 6, tiles: [] })
    assert.equal((await b('GET', '/api/dashboards')).data.length, 0)
})

test('dashboards: validation, save, share as copy with linked dashboards', async () => {
    const owner = client()
    const friend = client()
    await owner('POST', '/api/signup', { username: 'erin', password: 'longenough' })
    await friend('POST', '/api/signup', { username: 'frank', password: 'longenough' })
    assert.equal((await owner('PUT', '/api/dashboards/x', { name: 'X', columns: 99, tiles: [] })).status, 400)
    const home = {
        name: 'Home', icon: 'home', columns: 6, tiles: [
            { id: 't1', type: 'link', target: 'sauna', x: 0, y: 0, w: 2, h: 1 },
            { id: 't2', type: 'calendar', integrationId: 'secret-cal', x: 2, y: 0, w: 2, h: 2 },
        ],
    }
    const sauna = { name: 'Sauna', icon: 'sauna', columns: 4, tiles: [{ id: 't1', type: 'link', target: 'home', x: 0, y: 0, w: 1, h: 1 }] }
    assert.equal((await owner('PUT', '/api/dashboards/home', home)).status, 200)
    assert.equal((await owner('PUT', '/api/dashboards/sauna', sauna)).status, 200)
    // the friend already has a "home"
    await friend('PUT', '/api/dashboards/home', { name: 'My home', columns: 6, tiles: [] })

    const { token } = (await owner('POST', '/api/dashboards/home/share', {})).data
    assert.ok(token)
    const preview = (await friend('GET', `/api/shares/${token}`)).data
    assert.equal(preview.from, 'erin')
    assert.equal(preview.linked, 1)
    assert.equal(preview.dashboard.tiles[1].integrationId, undefined, 'secrets are not shared')

    const copy = (await friend('POST', `/api/shares/${token}/copy`, { includeLinked: true })).data
    assert.equal(copy.count, 2)
    const mine = (await friend('GET', '/api/dashboards')).data
    assert.equal(mine.length, 3)
    const newHome = mine.find((d) => d.id === copy.id)
    assert.notEqual(newHome.id, 'home')
    const newSauna = mine.find((d) => d.name === 'Sauna')
    assert.equal(newHome.tiles[0].target, newSauna.id, 'links point at the copies')
    assert.equal(newSauna.tiles[0].target, newHome.id)
    assert.equal(newHome.copiedFrom, 'erin')

    // Changing the original doesn't change the copy; revoking kills the link.
    await owner('PUT', '/api/dashboards/home', { ...home, name: 'Changed' })
    assert.equal((await friend('GET', '/api/dashboards')).data.find((d) => d.id === copy.id).name, 'Home')
    await owner('DELETE', '/api/dashboards/home/share')
    assert.equal((await friend('GET', `/api/shares/${token}`)).status, 404)
})

test('cleanDashboard rejects bad tiles', () => {
    assert.throws(() => cleanDashboard({ id: 'a', name: 'A', columns: 6, tiles: [{ id: 't', type: 'evil', x: 0, y: 0, w: 1, h: 1 }] }))
    assert.throws(() => cleanDashboard({ id: 'a', name: 'A', columns: 6, tiles: [{ id: 't', type: 'clock', x: -1, y: 0, w: 1, h: 1 }] }))
    assert.equal(cleanDashboard({ id: 'a', name: ' A ', columns: 6, tiles: [] }).name, 'A')
})

test('integrations: secrets never come back', async () => {
    const api = client()
    await api('POST', '/api/signup', { username: 'gina', password: 'longenough' })
    assert.equal((await api('POST', '/api/integrations', { type: 'calendar', secret: { url: 'http://127.0.0.1/x.ics' } })).status, 400)
    assert.equal((await api('POST', '/api/integrations', { type: 'mail', secret: { host: 'localhost', user: 'u', port: 993 } })).status, 400)
    const list = (await api('GET', '/api/integrations')).data
    assert.deepEqual(list.items, [])
})

test('SSRF guard and calendar URLs', async () => {
    await assert.rejects(assertPublicHost('localhost'))
    await assert.rejects(assertPublicHost('127.0.0.1'))
    await assert.rejects(assertPublicHost('10.1.2.3'))
    await assert.rejects(assertPublicHost('192.168.1.1'))
    await assert.rejects(assertPublicHost('::1'))
    await assertPublicHost('8.8.8.8')
    assert.equal(normaliseCalendarUrl('webcal://example.com/a.ics'), 'https://example.com/a.ics')
    assert.throws(() => normaliseCalendarUrl('http://example.com/a.ics'))
})

test('calendar: recurring events, exceptions and all-day events', () => {
    const ics = [
        'BEGIN:VCALENDAR', 'VERSION:2.0',
        'BEGIN:VEVENT', 'UID:1', 'SUMMARY:Sauna', 'DTSTART:20261102T160000Z', 'DTEND:20261102T180000Z', 'RRULE:FREQ=WEEKLY;COUNT=4',
        'EXDATE:20261109T160000Z', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:2', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261106', 'DTEND;VALUE=DATE:20261107', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:3', 'SUMMARY:Past', 'DTSTART:20261001T100000Z', 'DTEND:20261001T110000Z', 'END:VEVENT',
        'END:VCALENDAR',
    ].join('\r\n')
    const events = upcomingEvents(ics, { from: new Date('2026-10-31T00:00:00Z'), days: 30, max: 10 })
    assert.deepEqual(events.map((e) => e.title), ['Sauna', 'Holiday', 'Sauna', 'Sauna'])
    assert.equal(events[0].start, '2026-11-02T16:00:00.000Z')
    assert.equal(events[1].allDay, true)
    assert.ok(!events.some((e) => e.start.startsWith('2026-11-09')), 'EXDATE removes an occurrence')
})

test('weather: Open-Meteo response is reshaped', async () => {
    const hours = Array.from({ length: 48 }, (_, i) => `2026-10-31T${String(i % 24).padStart(2, '0')}:00`)
    const fake = async (url) => {
        assert.match(url, /api\.open-meteo\.com/)
        return {
            ok: true,
            json: async () => ({
                timezone: 'Europe/Helsinki',
                current: { time: '2026-10-31T10:15', temperature_2m: 3.4, apparent_temperature: 0.1, weather_code: 3, wind_speed_10m: 4.2, is_day: 1, precipitation: 0 },
                hourly: { time: hours, temperature_2m: hours.map(() => 3), weather_code: hours.map(() => 3), precipitation_probability: hours.map(() => 10), is_day: hours.map(() => 1) },
                daily: { time: ['2026-10-31'], temperature_2m_max: [5], temperature_2m_min: [1], weather_code: [61], precipitation_sum: [2.5], sunrise: ['2026-10-31T08:01'], sunset: ['2026-10-31T16:20'] },
            }),
        }
    }
    const w = await fetchWeather(60, 24, fake)
    assert.equal(w.current.temperature, 3.4)
    assert.equal(w.hourly[0].time, '2026-10-31T11:00')
    assert.equal(w.hourly.length, 24)
    assert.equal(w.daily[0].code, 61)
})

// ---- push events, against a fake SmartThings ----
const ST_LOC = 'st-loc-1'
const ST_APP = 'installed-app-1'
const ST_LAMP = 'st-lamp-1'
const KEY_ID = '/pl/test/key-1'

function fakeSmartThings() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    const calls = []
    const subscriptions = []
    const devices = [{
        deviceId: ST_LAMP, label: 'Hall lamp', roomId: 'r1', healthState: { state: 'ONLINE' },
        components: [{ id: 'main', categories: [{ name: 'Light', categoryType: 'manufacturer' }], capabilities: [
            { id: 'switch', status: { switch: { value: 'off' } } },
            { id: 'switchLevel', status: { level: { value: 40, unit: '%' } } },
        ] }],
    }]
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
    async function fetchImpl(url, opts = {}) {
        const method = opts.method || 'GET'
        const u = new URL(url)
        calls.push({ method, url: String(url), body: opts.body ? String(opts.body) : undefined })
        if (u.hostname === 'key.smartthings.com') {
            return u.pathname === KEY_ID ? new Response(publicKey.export({ type: 'spki', format: 'pem' })) : new Response('', { status: 404 })
        }
        if (u.hostname === 'confirm.smartthings.com') return json({})
        if (fake.refuse) return fake.refuse()
        if (u.pathname === '/oauth/token') return json({ access_token: 'at', refresh_token: 'rt', expires_in: 86400, installed_app_id: ST_APP })
        const p = u.pathname.replace(/^\/v1/, '')
        if (p === `/installedapps/${ST_APP}`) return json({ installedAppId: ST_APP, locationId: ST_LOC })
        if (p === `/installedapps/${ST_APP}/subscriptions`) {
            if (method === 'DELETE') return json({ count: 0 })
            subscriptions.push(JSON.parse(opts.body))
            return json({ id: `sub-${subscriptions.length}` })
        }
        if (p === `/locations/${ST_LOC}`) return json({ locationId: ST_LOC, name: 'Pushy home', temperatureScale: 'C' })
        if (p === `/locations/${ST_LOC}/rooms`) return json({ items: [{ roomId: 'r1', name: 'Hall' }] })
        if (p === '/scenes') return json({ items: [] })
        if (p === `/locations/${ST_LOC}/modes`) return json({ items: [{ id: 'm-home', label: 'Home' }, { id: 'm-away', label: 'Away' }] })
        if (p === `/locations/${ST_LOC}/modes/current`) return json({ id: 'm-home', label: 'Home' })
        if (p === '/devices') return json({ items: structuredClone(devices) })
        return json({ error: { message: 'not found' } }, 404)
    }
    // Signs a body the way SmartThings does (draft-cavage, rsa-sha256 over target, digest, date).
    function signed(body, { key = privateKey, keyId = KEY_ID, date = new Date().toUTCString(), path = '/smartthings/events' } = {}) {
        const raw = JSON.stringify(body)
        const digest = 'SHA256=' + crypto.createHash('sha256').update(raw).digest('base64')
        const signature = crypto.sign('sha256', Buffer.from(`(request-target): post ${path}\ndigest: ${digest}\ndate: ${date}`), key).toString('base64')
        return {
            raw,
            headers: {
                'Content-Type': 'application/json', Digest: digest, Date: date,
                Authorization: `Signature keyId="${keyId}",signature="${signature}",headers="(request-target) digest date",algorithm="rsa-sha256"`,
            },
        }
    }
    // refuse: when set, answers every SmartThings request instead (e.g. with a 402).
    const fake = { fetchImpl, calls, subscriptions, signed, refuse: null }
    return fake
}

async function startPushApp(fake, overrides = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctrldash-push-'))
    const config = loadConfig({ dataDir: dir, fixtures: [], pollIntervalMs: 10000, pushResyncMs: 60000, longPollMs: 1500, ...overrides })
    config.smartthings = { ...config.smartthings, clientId: 'cid', clientSecret: 'secret', push: true }
    const created = createApp(config, { fetchImpl: fake.fetchImpl })
    const srv = await new Promise((resolve) => { const s = created.app.listen(0, () => resolve(s)) })
    const root = `http://127.0.0.1:${srv.address().port}`
    const close = () => {
        srv.close()
        created.store.flush()
        clearTimeout(created.store.timer)
        for (const loc of created.hub.locations.values()) clearTimeout(loc.timer)
        created.forwarder.stop()
        fs.rmSync(dir, { recursive: true, force: true })
    }
    return { root, close, ...created }
}

// Signs up and connects the fake location through the real OAuth routes.
async function connectFakeLocation({ root, store }, username) {
    const api = client(root)
    await api('POST', '/api/signup', { username, password: 'longenough' })
    const start = await api('GET', '/auth/smartthings/start')
    assert.equal(start.status, 302)
    const state = new URL(start.headers.get('location')).searchParams.get('state')
    const back = await api('GET', `/auth/smartthings/callback?code=c0de&state=${state}`)
    assert.match(back.headers.get('location'), /connected=Pushy/)
    // Subscribing runs after the redirect; wait for its outcome.
    const conn = () => store.allUsers().find((u) => u.username === username)?.connections?.[0]
    for (let i = 0; i < 100 && !conn()?.subscriptions; i++) await new Promise((r) => setTimeout(r, 10))
    assert.ok(conn()?.subscriptions, 'subscribing finished')
    return api
}

const deviceEvent = (value) => ({
    messageType: 'EVENT',
    eventData: {
        installedApp: { installedAppId: ST_APP, locationId: ST_LOC },
        events: [{
            eventTime: '2026-11-01T10:00:00Z', eventType: 'DEVICE_EVENT',
            deviceEvent: { eventId: 'e1', locationId: ST_LOC, deviceId: ST_LAMP, componentId: 'main', capability: 'switch', attribute: 'switch', value, valueType: 'string', stateChange: true, subscriptionName: 'ctrlAll' },
        }],
    },
})

const post = (root, { raw, headers }) => fetch(root + '/smartthings/events', { method: 'POST', headers, body: raw })

test('push: connecting subscribes to device, health, mode and lifecycle events', async () => {
    const fake = fakeSmartThings()
    const app = await startPushApp(fake)
    try {
        await connectFakeLocation(app, 'pia')
        const subCalls = fake.calls.filter((c) => c.url.includes(`/installedapps/${ST_APP}/subscriptions`))
        assert.equal(subCalls[0].method, 'DELETE', 'old subscriptions are cleared first')
        assert.deepEqual(fake.subscriptions, [
            { sourceType: 'DEVICE_HEALTH', deviceHealth: { locationId: ST_LOC, subscriptionName: 'ctrlHealth' } },
            { sourceType: 'MODE', mode: { locationId: ST_LOC, subscriptionName: 'ctrlMode' } },
            { sourceType: 'DEVICE_LIFECYCLE', deviceLifecycle: { locationId: ST_LOC, subscriptionName: 'ctrlLifecycle' } },
            // One per capability: SmartThings stores a capability wildcard but never delivers it.
            { sourceType: 'CAPABILITY', capability: { locationId: ST_LOC, capability: 'switch', attribute: '*', value: '*', stateChangeOnly: true, subscriptionName: 'ctrlCap0' } },
            { sourceType: 'CAPABILITY', capability: { locationId: ST_LOC, capability: 'switchLevel', attribute: '*', value: '*', stateChangeOnly: true, subscriptionName: 'ctrlCap1' } },
        ])
        const conn = app.store.allUsers()[0].connections[0]
        assert.equal(conn.installedAppId, ST_APP)
        assert.deepEqual(conn.subscriptions.capabilities, ['switch', 'switchLevel'])
        assert.equal(conn.subscriptions.v, 4)
        assert.ok(conn.subscriptions.at)
        assert.equal(app.hub.interval(app.hub.get(ST_LOC)), 60000, 'subscribed: poll only to resync')
    } finally {
        app.close()
    }
})

test('push: a signed device event updates the tile and wakes the long-poll; bad signatures change nothing', async () => {
    const fake = fakeSmartThings()
    const app = await startPushApp(fake)
    try {
        const api = await connectFakeLocation(app, 'paul')
        const s0 = (await api('GET', `/api/locations/${ST_LOC}/state?since=0`)).data
        assert.equal(s0.devices.find((d) => d.deviceId === ST_LAMP).components.main.switch.switch.value, 'off')

        // Rejected: no signature, tampered body, someone else's key, unknown key id, stale date,
        // signed for another path.
        const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
        const good = fake.signed(deviceEvent('on'))
        const bad = [
            { raw: good.raw, headers: { 'Content-Type': 'application/json', Digest: good.headers.Digest, Date: good.headers.Date } },
            { raw: good.raw.replace('"e1"', '"e2"'), headers: good.headers },
            fake.signed(deviceEvent('on'), { key: other }),
            fake.signed(deviceEvent('on'), { keyId: '/pl/test/unknown' }),
            fake.signed(deviceEvent('on'), { date: new Date(Date.now() - 3600e3).toUTCString() }),
            fake.signed(deviceEvent('on'), { path: '/somewhere/else' }),
        ]
        for (const request of bad) assert.equal((await post(app.root, request)).status, 200, 'ignored with a 200 so SmartThings does not retry')
        const sBad = (await api('GET', `/api/locations/${ST_LOC}/state?since=${s0.version}&epoch=${s0.epoch}`)).data
        assert.equal(sBad.version, s0.version, 'nothing changed')
        assert.equal(sBad.devices.length, 0)

        // Accepted: the waiting long-poll wakes with the new value.
        const t0 = Date.now()
        const wait = api('GET', `/api/locations/${ST_LOC}/state?since=${s0.version}&epoch=${s0.epoch}&wait=1`)
        await new Promise((r) => setTimeout(r, 100))
        assert.equal((await post(app.root, good)).status, 200)
        const s1 = (await wait).data
        assert.ok(Date.now() - t0 < 1400, 'long-poll should wake before its timeout')
        const updated = s1.devices.find((d) => d.deviceId === ST_LAMP)
        assert.equal(updated.components.main.switch.switch.value, 'on')
        assert.equal(updated.components.main.switch.switch.timestamp, '2026-11-01T10:00:00Z')
        assert.equal(updated.components.main.switchLevel.level.value, 40, 'other attributes are kept')

        // The same value again doesn't bump the version (duplicate events are harmless).
        await post(app.root, fake.signed(deviceEvent('on')))
        assert.equal((await api('GET', `/api/locations/${ST_LOC}/state?since=${s1.version}&epoch=${s1.epoch}`)).data.version, s1.version)

        // Health and mode events.
        const more = {
            messageType: 'EVENT',
            eventData: {
                installedApp: { installedAppId: ST_APP, locationId: ST_LOC },
                events: [
                    { eventType: 'DEVICE_HEALTH_EVENT', deviceHealthEvent: { locationId: ST_LOC, deviceId: ST_LAMP, status: 'OFFLINE', reason: 'NONE' } },
                    { eventType: 'MODE_EVENT', modeEvent: { locationId: ST_LOC, modeId: 'm-away' } },
                ],
            },
        }
        await post(app.root, fake.signed(more))
        const s2 = (await api('GET', `/api/locations/${ST_LOC}/state?since=${s1.version}&epoch=${s1.epoch}`)).data
        assert.equal(s2.devices[0].online, false)
        assert.equal(s2.mode.id, 'm-away')

        // Events for an installed app Ctrl- doesn't know are dropped without fetching a key.
        const keyFetches = () => fake.calls.filter((c) => c.url.startsWith('https://key.smartthings.com')).length
        const before = keyFetches()
        const stranger = deviceEvent('off')
        stranger.eventData.installedApp.installedAppId = 'someone-else'
        await post(app.root, fake.signed(stranger))
        assert.equal(keyFetches(), before)
        assert.equal((await api('GET', `/api/locations/${ST_LOC}/state?since=${s2.version}&epoch=${s2.epoch}`)).data.version, s2.version)
    } finally {
        app.close()
    }
})

test('push: CONFIRMATION fetches the confirmation URL, only on smartthings.com', async () => {
    const fake = fakeSmartThings()
    const app = await startPushApp(fake)
    try {
        const confirm = (url) => fake.signed({ messageType: 'CONFIRMATION', appId: 'app-1', confirmationData: { appId: 'app-1', confirmationUrl: url } })
        const url = 'https://confirm.smartthings.com/apps/app-1/confirm-registration?token=t'
        assert.equal((await post(app.root, confirm(url))).status, 200)
        assert.equal((await post(app.root, confirm('https://evil.example/steal'))).status, 200)
        assert.equal((await post(app.root, confirm('http://confirm.smartthings.com/plain-http'))).status, 200)
        for (let i = 0; i < 50 && !fake.calls.some((c) => c.url === url); i++) await new Promise((r) => setTimeout(r, 20))
        assert.ok(fake.calls.some((c) => c.url === url && c.method === 'GET'), 'the confirmation URL was fetched')
        assert.ok(!fake.calls.some((c) => c.url.includes('evil.example') || c.url.startsWith('http:')), 'other URLs are not fetched')

        // A signed confirmation re-subscribes the connections (subscriptions made before the
        // target existed may never deliver); an unsigned one doesn't.
        await connectFakeLocation(app, 'cora')
        const subscribeRounds = () => fake.calls.filter((c) => c.method === 'DELETE' && c.url.endsWith('/subscriptions')).length
        const rounds = subscribeRounds()
        const unsigned = confirm(url)
        delete unsigned.headers.Authorization
        await post(app.root, unsigned)
        await new Promise((r) => setTimeout(r, 100))
        assert.equal(subscribeRounds(), rounds, 'unsigned: no re-subscribe')
        await post(app.root, confirm(url))
        for (let i = 0; i < 50 && subscribeRounds() === rounds; i++) await new Promise((r) => setTimeout(r, 20))
        assert.equal(subscribeRounds(), rounds + 1, 'signed: re-subscribed')
    } finally {
        app.close()
    }
})

test('push: the server subscribes first to exactly the capabilities the client registry renders', () => {
    const src = fs.readFileSync(new URL('../public/js/caps.js', import.meta.url), 'utf8')
    const client = [...src.matchAll(/^ {2}C(?:\.([\w.]+)|\['([^']+)'\]) =/gm)].map((m) => m[1] || m[2])
    assert.ok(client.length > 20)
    assert.deepEqual([...TILE_CAPABILITIES].sort(), [...new Set(client)].sort(), 'update TILE_CAPABILITIES in server/smartthings/events.js')
})

test('push: poll interval follows the subscription state; capabilities stop at the limit', async () => {
    const conn = { id: 'c1', provider: 'smartthings', status: 'ok', installedAppId: 'ia', locations: [{ locationId: 'L' }] }
    const store = { allUsers: () => [{ connections: [conn] }], save() {} }
    const created = []
    let mode = 'fail'
    let throttles = 0
    const smartthings = {
        async deleteSubscriptions() { return {} },
        async createSubscription(c, body) {
            if (mode === 'fail') throw Object.assign(new Error('boom'), { status: 500 })
            if (mode === 'limit' && created.length >= 4) throw Object.assign(new Error('limit reached'), { status: 422 })
            // Throttled: every other request gets a 429 (the first with Retry-After: 2).
            if (mode === 'throttle' && (throttles += 1) % 2) throw Object.assign(new Error('Too Many Requests'), { status: 429, retryAfter: throttles === 1 ? 2 : null })
            created.push(body)
            return {}
        },
        async devices() {
            return [
                { deviceId: 'a', components: [{ id: 'main', capabilities: [{ id: 'switch' }, { id: 'refresh' }, { id: 'switchLevel' }, { id: 'custom.vendorThing' }] }] },
                { deviceId: 'b', components: [{ id: 'main', capabilities: [{ id: 'switch' }, { id: 'healthCheck' }, { id: 'custom.vendorThing' }] }] },
            ]
        },
    }
    const hub = new LocationHub({ store, config: { pollIntervalMs: 10000, pushResyncMs: 60000 }, providers: { smartthings } })
    const loc = hub.get('L')
    assert.equal(hub.interval(loc), 10000, 'not subscribed yet')
    assert.equal(await hub.ensureSubscriptions(conn), false)
    assert.ok(conn.subscriptions.failedAt)
    assert.equal(hub.interval(loc), 10000, 'subscribing failed: keep polling every 10 s')

    mode = 'ok'
    assert.equal(await hub.ensureSubscriptions(conn), true)
    assert.deepEqual(conn.subscriptions.capabilities, ['switch', 'switchLevel', 'custom.vendorThing'], 'tile capabilities first, then the rest; most common first; housekeeping skipped')
    assert.deepEqual(created.slice(3).map((b) => b.capability.capability), ['switch', 'switchLevel', 'custom.vendorThing'])
    assert.equal(hub.interval(loc), 60000, 'subscribed: PUSH_RESYNC_MS')

    // An older marker (the v1 capability wildcard) doesn't count as subscribed.
    conn.subscriptions = { at: Date.now(), capabilities: '*' }
    assert.equal(hub.interval(loc), 10000, 'old marker: poll every 10 s until re-subscribed')

    // A refusal (the per-app limit) keeps what was accepted and leaves the rest to the resync.
    mode = 'limit'
    created.length = 0
    assert.equal(await hub.ensureSubscriptions(conn), true)
    assert.deepEqual(conn.subscriptions.capabilities, ['switch'])
    assert.equal(hub.interval(loc), 60000)

    // 429 (throttling) is waited out and retried, honouring Retry-After; nothing is lost.
    const pauses = []
    hub.pause = async (ms) => { pauses.push(ms) }
    mode = 'throttle'
    created.length = 0
    assert.equal(await hub.ensureSubscriptions(conn), true)
    assert.deepEqual(conn.subscriptions.capabilities, ['switch', 'switchLevel', 'custom.vendorThing'])
    assert.equal(conn.subscriptions.skipped, undefined)
    assert.equal(created.length, 6)
    assert.deepEqual(pauses, [2000, 5000, 5000, 5000, 5000, 5000])

    // Runs for one connection don't overlap.
    mode = 'ok'
    const [a, b] = [hub.ensureSubscriptions(conn), hub.ensureSubscriptions(conn)]
    assert.equal(a, b)
    assert.equal(await a, true)
})

test('backoff: over the quota, state requests cause one SmartThings call per window and carry the error', async (t) => {
    const fake = fakeSmartThings()
    const app = await startPushApp(fake, { longPollMs: 300 })
    try {
        const api = await connectFakeLocation(app, 'quentin')
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
        const minutes = (n) => t.mock.timers.tick(n * 60e3)
        let retryAfter = null
        // Plain text, as from a gateway: the status must still be understood.
        fake.refuse = () => new Response('This account has exceeded its API quota', { status: 402, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
        fake.calls.length = 0
        const state = async (query = 'since=0') => (await api('GET', `/api/locations/${ST_LOC}/state?${query}`))
        const many = async () => {
            const answers = [...await Promise.all(Array.from({ length: 10 }, () => state()))]
            for (let i = 0; i < 10; i++) answers.push(await state())
            for (const a of answers) {
                assert.equal(a.status, 200)
                assert.equal(a.data.error, 'SmartThings is not responding.')
            }
            return answers[0].data
        }
        const { epoch, version } = await many()
        assert.equal(fake.calls.length, 1, 'one call for all the requests')
        assert.match(fake.calls[0].url, /\/devices\?/)

        // The long-poll waits although there is an error.
        const t0 = performance.now()
        assert.ok((await state(`since=${version}&epoch=${epoch}&wait=1`)).data.error)
        assert.ok(performance.now() - t0 >= 280, 'waited')

        // A command doesn't poll either.
        const command = await api('POST', `/api/locations/${ST_LOC}/devices/${ST_LAMP}/commands`, { commands: [{ capability: 'switch', command: 'on' }] })
        assert.equal(command.status, 502)
        assert.equal(command.data.error, 'SmartThings is not responding.')

        minutes(14)
        await many()
        assert.equal(fake.calls.length, 1, 'at least 15 minutes')
        minutes(2)
        retryAfter = '3600'
        await many()
        assert.equal(fake.calls.length, 2)
        minutes(59)
        await many()
        assert.equal(fake.calls.length, 2, 'Retry-After is honoured when it is longer')

        // It works again.
        minutes(2)
        fake.refuse = null
        const s = (await state()).data
        assert.equal(s.error, null)
        assert.equal(s.devices[0].room, 'Hall', 'room names are there from the first poll')
        assert.equal(s.location.name, 'Pushy home')

        // Connecting the location again ends the backoff.
        const loc = app.hub.get(ST_LOC)
        fake.refuse = () => new Response('{}', { status: 429 })
        await app.hub.poll(loc)
        assert.equal(app.hub.backoffLeft(loc), 15 * 60e3)
        fake.refuse = null
        app.hub.connected(ST_LOC)
        await app.hub.poll(loc)
        assert.equal(loc.error, null)
    } finally {
        app.close()
    }
})

test('backoff: scheduled polls slow down, events and re-reads respect it, a success resets it', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 })
    const conn = (id, refreshedAt) => ({ id, provider: 'smartthings', status: 'ok', refreshedAt, locations: [{ locationId: 'L' }] })
    const connections = [conn('c1', 1)]
    const calls = []
    const failing = {} // connection id -> status
    const answer = (what, value) => async (c) => {
        calls.push({ what, conn: c.id, at: (Date.now() - 1e12) / 1000 })
        if (failing[c.id]) throw Object.assign(new Error('no'), { status: failing[c.id] })
        return value()
    }
    const smartthings = {
        devices: answer('devices', () => [{ deviceId: 'd', label: 'Lamp', components: [{ id: 'main', capabilities: [{ id: 'switch', status: { switch: { value: 'off' } } }] }] }]),
        location: answer('location', () => ({ locationId: 'L', name: 'Home' })),
        rooms: answer('rooms', () => []), scenes: answer('scenes', () => []), modes: answer('modes', () => []),
        deviceStatus: answer('status', () => ({ components: {} })), deviceHealth: answer('health', () => ({ state: 'ONLINE' })),
    }
    const hub = new LocationHub({
        store: { allUsers: () => [{ connections }], save() {} },
        config: { pollIntervalMs: 10000, pushResyncMs: 60000, idleAfterMs: 120000 }, providers: { smartthings },
    })
    const loc = hub.get('L')
    const polls = () => calls.filter((c) => c.what === 'devices').map((c) => c.at)
    // A client keeps watching while the seconds go by.
    const seconds = async (n) => {
        for (let i = 0; i < n; i++) {
            hub.watch(loc)
            t.mock.timers.tick(1000)
            await new Promise((resolve) => setImmediate(resolve))
        }
    }
    await hub.poll(loc)
    assert.equal(loc.error, null)

    calls.length = 0
    failing.c1 = 500
    await seconds(1000)
    assert.deepEqual(polls(), [10, 20, 40, 80, 160, 320, 620, 920], '10 s, doubling, at most 5 min')
    assert.equal(calls.length, 8, 'and nothing else is called')

    // Within the window: a lifecycle event, an unknown mode and the re-read after a command.
    hub.applyEvents(connections[0], [{ kind: 'lifecycle', locationId: 'L' }, { kind: 'mode', locationId: 'L', modeId: 'new' }])
    await hub.refreshDevice(loc, connections[0], 'd')
    assert.equal(calls.length, 8)

    // A success wakes the waiting clients, although no device changed, and resets the backoff.
    let woken = 0
    loc.waiters.add(() => { woken += 1 })
    delete failing.c1
    await seconds(220)
    assert.equal(polls()[8], 1220)
    assert.equal(woken, 1)
    assert.equal(loc.error, null)
    assert.equal(loc.failures, 0)
    calls.length = 0
    failing.c1 = 500
    await seconds(30)
    assert.deepEqual(polls(), [1230, 1240], 'starts from 10 s again')

    // Another user's working connection: the blocked one isn't tried again on every poll.
    failing.c1 = 402
    connections.push(conn('c2', 0))
    calls.length = 0
    await seconds(60)
    const tried = calls.filter((c) => c.what === 'devices').map((c) => c.conn)
    assert.deepEqual(tried.slice(0, 4), ['c1', 'c2', 'c2', 'c2'])
    assert.equal(tried.filter((c) => c === 'c1').length, 1)
    clearTimeout(loc.timer)
})

test('forward: events of the chosen locations go to FORWARD_URL with names, and again after a failure', async () => {
    const fake = fakeSmartThings()
    const received = []
    const answers = [500]
    const fetchImpl = async (url, opts = {}) => {
        if (new URL(url).hostname !== 'correl8.example') return fake.fetchImpl(url, opts)
        received.push({ auth: opts.headers.Authorization, body: JSON.parse(opts.body) })
        return new Response('{}', { status: answers.shift() || 200 })
    }
    const forward = { url: 'https://correl8.example/receive/smartthings', token: 'invented-token', locations: [ST_LOC], retryMs: [30] }
    const app = await startPushApp({ ...fake, fetchImpl }, { forward })
    const until = async (check) => {
        for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
        assert.ok(check(), 'in time')
    }
    try {
        await connectFakeLocation(app, 'fred')
        await post(app.root, fake.signed(deviceEvent('on')))
        await until(() => received.length === 2)
        assert.equal(received[0].auth, 'Bearer invented-token')
        assert.deepEqual(received[1].body, received[0].body, 'the same events again after a 500')
        assert.deepEqual(received[1].body.events, [{
            id: 'e1', time: '2026-11-01T10:00:00Z', kind: 'device', locationId: ST_LOC, location: 'Pushy home', deviceId: ST_LAMP,
            device: 'Hall lamp', room: 'Hall', component: 'main', capability: 'switch', attribute: 'switch', value: 'on',
        }])

        const more = {
            messageType: 'EVENT',
            eventData: {
                installedApp: { installedAppId: ST_APP, locationId: ST_LOC },
                events: [
                    { eventTime: '2026-11-01T10:01:00Z', eventType: 'MODE_EVENT', modeEvent: { eventId: 'e2', locationId: ST_LOC, modeId: 'm-away' } },
                    { eventTime: '2026-11-01T10:02:00Z', eventType: 'DEVICE_HEALTH_EVENT', deviceHealthEvent: { eventId: 'e3', locationId: ST_LOC, deviceId: ST_LAMP, status: 'OFFLINE' } },
                    { eventTime: '2026-11-01T10:03:00Z', eventType: 'DEVICE_LIFECYCLE_EVENT', deviceLifecycleEvent: { locationId: ST_LOC, deviceId: ST_LAMP, lifecycle: 'UPDATE' } },
                ],
            },
        }
        const firstNames = app.forwarder.names.get(ST_LOC).value
        await post(app.root, fake.signed(more))
        await until(() => received.length === 3)
        assert.deepEqual(received[2].body.events.map((e) => [e.kind, e.value]), [['mode', 'Away'], ['health', 'OFFLINE']])
        assert.equal(received[2].body.events[0].modeId, 'm-away')
        // The lifecycle event made the names be read again; after that they are kept.
        const secondNames = app.forwarder.names.get(ST_LOC).value
        assert.notEqual(secondNames, firstNames)
        await post(app.root, fake.signed(deviceEvent('off')))
        await until(() => received.length === 4)
        assert.equal(app.forwarder.names.get(ST_LOC).value, secondNames)
    } finally {
        app.close()
    }
})

test('forward: off without all settings, and never for other locations', () => {
    const conn = { locations: [{ locationId: 'mine' }, { locationId: 'theirs' }] }
    const event = (locationId) => ({ kind: 'device', time: '2026-11-01T10:00:00Z', locationId, deviceId: 'd', capability: 'switch', attribute: 'switch', value: 'on' })
    const sent = []
    const fetchImpl = async () => { sent.push(1); return new Response('{}') }
    const off = new EventForwarder({ config: { forward: { url: 'https://correl8.example/', token: '', locations: ['mine'] } }, fetchImpl })
    assert.equal(off.enabled, false)
    assert.equal(off.accept(conn, [event('mine')]), 0)
    const on = new EventForwarder({ config: { forward: { url: 'https://correl8.example/', token: 't', locations: ['mine', 'elsewhere'] } }, fetchImpl })
    on.send = async () => {} // only what is queued matters here
    assert.equal(on.accept(conn, [event('mine'), event('theirs'), event('elsewhere')]), 1, 'listed, and covered by the connection')
    assert.deepEqual(on.queue.map((e) => e.locationId), ['mine'])
})

test('client layout: swap, push-down and flow', () => {
    const sandbox = { window: {}, navigator: { language: 'fi' }, document: { documentElement: { getAttribute: () => '' } } }
    sandbox.window = sandbox
    vm.createContext(sandbox)
    for (const f of ['util.js', 'layout.js']) vm.runInContext(fs.readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8'), sandbox)
    const L = sandbox.CD.layout
    const rects = [{ id: 'a', x: 0, y: 0, w: 1, h: 1 }, { id: 'b', x: 1, y: 0, w: 1, h: 1 }, { id: 'c', x: 0, y: 1, w: 2, h: 1 }]
    const swapped = L.resolve(rects, 'a', { x: 1, y: 0, w: 1, h: 1 })
    const str = (list, f) => list.map(f).join(' ')
    assert.equal(str(swapped, (r) => `${r.id}${r.x}${r.y}`), 'a10 b00 c01')
    const pushed = L.resolve(rects, 'c', { x: 0, y: 0, w: 2, h: 1 })
    assert.equal(str(pushed, (r) => `${r.id}${r.x}${r.y}`), 'a01 b11 c00')
    const flowed = L.flow([{ id: 'w', x: 0, y: 0, w: 4, h: 1 }, { id: 's', x: 4, y: 0, w: 1, h: 1 }], 3)
    assert.equal(str(flowed, (r) => `${r.id}${r.x}${r.y}${r.w}`), 'w003 s011')
    assert.equal(sandbox.CD.u.num(21.55, 1), '21,6')
    assert.equal(sandbox.CD.u.num(21691.5, 0), '21 692')
})

test('client live updates: an answer with an error slows the loop down', async () => {
    const sandbox = { navigator: { language: 'fi' }, document: { documentElement: { getAttribute: () => '' } } }
    sandbox.window = sandbox
    const delays = []
    let tick
    sandbox.setTimeout = (fn, ms) => { delays.push(ms); tick = fn }
    vm.createContext(sandbox)
    for (const f of ['util.js', 'layout.js', 'app.js']) vm.runInContext(fs.readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8'), sandbox)
    const CD = sandbox.CD
    let error = 'SmartThings is not responding.'
    CD.u.api = async () => ({ epoch: 'e', version: 0, full: true, error, devices: [] })
    CD.app.onLocationUpdate = () => {}
    CD.live.start('L')
    const answered = () => new Promise((resolve) => setImmediate(resolve))
    await answered()
    for (let i = 0; i < 16; i++) { tick(); await answered() }
    assert.deepEqual(delays.slice(0, 3), [2000, 4000, 6000])
    assert.equal(delays.at(-1), 30000, 'at most 30 s')
    error = null
    tick()
    await answered()
    assert.equal(delays.at(-1), 30, 'back to normal')
    error = 'again'
    tick()
    await answered()
    assert.equal(delays.at(-1), 2000)
})
