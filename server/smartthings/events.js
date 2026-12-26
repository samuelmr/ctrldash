// SmartThings push events for the OAuth-In (API_ONLY) app: HTTP signature check, envelope
// parsing and the subscription requests made for each connection.
//
// SmartThings POSTs to the app's target URL (apiOnly.targetUrl). Requests are signed with
// draft-cavage HTTP signatures:
//   Authorization: Signature keyId="/pl/useast2/1e-1b-…",signature="…",
//                  headers="(request-target) digest date",algorithm="rsa-sha256"
//   Digest: SHA256=<base64 sha256 of the body>
// The keyId is a path on key.smartthings.com that serves the signing certificate (PEM), as in
// @smartthings/smartapp's authorizer. Keys under /SmartThings are per-app keys of the older
// webhook SmartApps; an API_ONLY app has none, so those are refused.
//
// Envelope (captured in SmartThingsCommunity/api-app-subscription-example-js):
//   { messageType: 'EVENT', eventData: { installedApp: { installedAppId, locationId },
//     events: [{ eventTime, eventType: 'DEVICE_EVENT', deviceEvent: { locationId, deviceId,
//     componentId, capability, attribute, value, valueType, stateChange, subscriptionName } }] } }
//   { messageType: 'CONFIRMATION', confirmationData: { appId, confirmationUrl } }
// Webhook SmartApps send the same bodies with `lifecycle` instead of `messageType`.
import crypto from 'node:crypto'

export const EVENTS_PATH = '/smartthings/events'
const MAX_SKEW_MS = 5 * 60e3 // the SDK's http-signature default
const KEY_TTL_MS = 24 * 3600e3
const KEY_FAIL_TTL_MS = 5 * 60e3
const MAX_KEYS = 50

// ---- subscriptions ----

// Bump when the set of subscriptions changes: connections with an older marker are
// re-subscribed at startup. v2: no capability wildcard (see below). v3: tile capabilities first.
// v4: throttling (429) is waited out instead of ending the run.
export const SUBSCRIPTION_VERSION = 4

export const SUBSCRIPTION_NAMES = { health: 'ctrlHealth', mode: 'ctrlMode', lifecycle: 'ctrlLifecycle' }

// Device health (offline badges), mode changes and device lifecycle (added/removed devices
// trigger a full poll). Device events come from one capabilityRequest per capability:
// SmartThings accepts and stores `capability: "*"` but delivers nothing for it (tested live on
// 2026-11-03), while a named capability delivers within about a second.
export function subscriptionRequests(locationId) {
    const n = SUBSCRIPTION_NAMES
    return [
        { sourceType: 'DEVICE_HEALTH', deviceHealth: { locationId, subscriptionName: n.health } },
        { sourceType: 'MODE', mode: { locationId, subscriptionName: n.mode } },
        { sourceType: 'DEVICE_LIFECYCLE', deviceLifecycle: { locationId, subscriptionName: n.lifecycle } },
    ]
}

// Capabilities the tiles render (the registry in public/js/caps.js; a test keeps the two in
// step). They are subscribed first; other capabilities follow, the most common first.
export const TILE_CAPABILITIES = new Set([
    'switch', 'switchLevel', 'colorControl', 'colorTemperature', 'powerMeter', 'energyMeter', 'powerConsumptionReport',
    'voltageMeasurement', 'currentMeasurement', 'temperatureMeasurement', 'relativeHumidityMeasurement', 'dewPoint',
    'carbonDioxideMeasurement', 'airQualitySensor', 'moldHealthConcern', 'illuminanceMeasurement', 'contactSensor',
    'motionSensor', 'accelerationSensor', 'presenceSensor', 'lock', 'battery', 'button', 'smokeDetector',
    'carbonMonoxideDetector', 'waterSensor', 'tamperAlert', 'temperatureAlarm', 'soundSensor', 'thermostatHeatingSetpoint',
    'thermostatCoolingSetpoint', 'thermostatMode', 'thermostatOperatingState', 'windowShade', 'windowShadeLevel',
    'audioVolume', 'audioMute', 'mediaPlayback', 'tvChannel', 'mediaInputSource', 'signalStrength', 'washerOperatingState',
    'dryerOperatingState', 'dishwasherOperatingState', 'ovenOperatingState', 'signalahead13665.applianceoperationstatesv2',
    'samsungce.doorState', 'beachprepare14195.spotPrice',
])

// One capability (every attribute) across the location.
export function capabilityRequest(locationId, capability, subscriptionName) {
    return {
        sourceType: 'CAPABILITY',
        capability: { locationId, capability, attribute: '*', value: '*', stateChangeOnly: true, subscriptionName },
    }
}

// ---- signatures ----

export function parseSignatureHeader(value) {
    const match = /^Signature\s+(.*)$/i.exec(String(value || '').trim())
    if (!match) return null
    const params = {}
    for (const [, key, val] of match[1].matchAll(/(\w+)="([^"]*)"/g)) params[key] = val
    if (!params.keyId || !params.signature) return null
    return {
        keyId: params.keyId,
        signature: params.signature,
        algorithm: (params.algorithm || '').toLowerCase(),
        headers: (params.headers || 'date').toLowerCase().split(/\s+/).filter(Boolean),
    }
}

// Fetches and caches the signing keys (certificates) by keyId.
export class KeyResolver {
    constructor({ baseUrl, fetchImpl = globalThis.fetch }) {
        this.baseUrl = baseUrl.replace(/\/$/, '')
        this.fetch = fetchImpl
        this.cache = new Map() // keyId -> { key, until } (key null = failed)
    }

    async get(keyId) {
        if (!/^\/[\w.:/-]{1,200}$/.test(keyId) || keyId.includes('..') || keyId.startsWith('/SmartThings')) return null
        const hit = this.cache.get(keyId)
        if (hit && hit.until > Date.now()) return hit.key
        let key = null
        try {
            const response = await this.fetch(this.baseUrl + keyId)
            if (response.ok) key = toPublicKey(await response.text())
        } catch {
            key = null
        }
        if (this.cache.size >= MAX_KEYS) this.cache.delete(this.cache.keys().next().value)
        this.cache.set(keyId, { key, until: Date.now() + (key ? KEY_TTL_MS : KEY_FAIL_TTL_MS) })
        return key
    }
}

function toPublicKey(pem) {
    if (pem.includes('BEGIN CERTIFICATE')) {
        const cert = new crypto.X509Certificate(pem)
        const now = Date.now()
        if (Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) < now) return null
        return cert.publicKey
    }
    return crypto.createPublicKey(pem)
}

function digestMatches(header, rawBody) {
    const expected = crypto.createHash('sha256').update(rawBody).digest('base64')
    return String(header || '').split(',').some((part) => {
        const m = /^\s*SHA-?256=(.+?)\s*$/i.exec(part)
        return m && m[1] === expected
    })
}

// Checks a pushed request. `path` is the request target SmartThings signed (the target URL's
// path). Resolves { ok: true } or { ok: false, reason }.
export async function verifyRequest({ method, path, headers, rawBody, keys, now = Date.now() }) {
    const sig = parseSignatureHeader(headers.authorization || headers.signature)
    if (!sig) return { ok: false, reason: 'no signature' }
    if (sig.algorithm !== 'rsa-sha256') return { ok: false, reason: `algorithm ${sig.algorithm || 'missing'}` }
    // The body must be covered (via the digest), and so must the target and the date.
    for (const h of ['(request-target)', 'digest', 'date']) {
        if (!sig.headers.includes(h)) return { ok: false, reason: `${h} not signed` }
    }
    if (!digestMatches(headers.digest, rawBody)) return { ok: false, reason: 'digest mismatch' }
    const date = Date.parse(headers.date)
    if (!Number.isFinite(date) || Math.abs(now - date) > MAX_SKEW_MS) return { ok: false, reason: 'stale date' }
    const lines = []
    for (const h of sig.headers) {
        if (h === '(request-target)') lines.push(`(request-target): ${method.toLowerCase()} ${path}`)
        else if (headers[h] === undefined) return { ok: false, reason: `${h} missing` }
        else lines.push(`${h}: ${headers[h]}`)
    }
    const key = await keys.get(sig.keyId)
    if (!key) return { ok: false, reason: 'unknown key' }
    let ok = false
    try {
        ok = crypto.verify('sha256', Buffer.from(lines.join('\n')), key, Buffer.from(sig.signature, 'base64'))
    } catch {
        ok = false
    }
    return ok ? { ok: true } : { ok: false, reason: 'bad signature' }
}

// ---- envelope ----

export function parseEnvelope(body) {
    if (!body || typeof body !== 'object') return { type: null }
    const type = String(body.messageType || body.lifecycle || '').toUpperCase()
    if (type === 'CONFIRMATION') {
        return { type, appId: body.confirmationData?.appId || null, confirmationUrl: body.confirmationData?.confirmationUrl || null }
    }
    if (type === 'PING') return { type, challenge: body.pingData?.challenge }
    if (type === 'EVENT') {
        const data = body.eventData || {}
        return {
            type,
            installedAppId: data.installedApp?.installedAppId || null,
            locationId: data.installedApp?.locationId || null,
            events: (Array.isArray(data.events) ? data.events : []).map(normalizeEvent).filter(Boolean),
        }
    }
    return { type }
}

// Flattens one event to { kind, locationId, deviceId, … }; null for kinds Ctrl- doesn't use.
export function normalizeEvent(e) {
    if (!e || typeof e !== 'object') return null
    const time = e.eventTime || null
    // SmartThings' own id, so that a service events are forwarded to can recognise a repeat
    const id = (e.deviceEvent || e.deviceHealthEvent || e.modeEvent || {}).eventId
    const eventId = id ? { eventId: id } : {}
    const d = e.deviceEvent
    if (e.eventType === 'DEVICE_EVENT' && d && d.deviceId && d.capability && d.attribute) {
        const out = {
            kind: 'device', time, locationId: d.locationId, deviceId: d.deviceId, componentId: d.componentId || 'main',
            capability: d.capability, attribute: d.attribute, value: d.value, ...eventId,
        }
        if (d.unit) out.unit = d.unit
        return out
    }
    const h = e.deviceHealthEvent
    if (e.eventType === 'DEVICE_HEALTH_EVENT' && h && h.deviceId && h.status) {
        return { kind: 'health', time, locationId: h.locationId, deviceId: h.deviceId, status: h.status, ...eventId }
    }
    const m = e.modeEvent
    if (e.eventType === 'MODE_EVENT' && m && m.modeId) return { kind: 'mode', time, locationId: m.locationId, modeId: m.modeId, ...eventId }
    const l = e.deviceLifecycleEvent
    if (e.eventType === 'DEVICE_LIFECYCLE_EVENT' && l) {
        return { kind: 'lifecycle', time, locationId: l.locationId, deviceId: l.deviceId || null, lifecycle: l.lifecycle || null }
    }
    return null
}

// Only SmartThings' own https URLs are fetched to confirm the target.
export function isConfirmationUrl(value) {
    try {
        const url = new URL(value)
        return url.protocol === 'https:' && (url.hostname === 'smartthings.com' || url.hostname.endsWith('.smartthings.com'))
    } catch {
        return false
    }
}
