// Passes on the pushed SmartThings events of chosen locations to another service, such as a
// Correl8 receiver: FORWARD_URL, FORWARD_TOKEN (sent as a Bearer token) and FORWARD_LOCATIONS
// (location ids). Off unless all three are set, so nobody's events leave Ctrl- by default.
//
// Each event gets the names Ctrl- knows: location, room, device and mode. They are read from
// SmartThings with the token of the connection the events came with, and kept for an hour.
// Events wait in memory (at most MAX_QUEUE) until the service answers 2xx, and are sent again
// after a failure; the service has to accept a repeat, which events with ids make harmless.
// Like everywhere in Ctrl-, events are never written to disk or to the log.
import { log } from './log.js'

const MAX_QUEUE = 20000
const BATCH = 500
const NAMES_TTL_MS = 3600e3
const NAMES_RETRY_MS = 5 * 60e3
const SEND_TIMEOUT_MS = 30e3
const RETRY_MS = [5e3, 15e3, 60e3, 300e3]

export class EventForwarder {
    constructor({ config, api, fetchImpl = globalThis.fetch, now = Date.now }) {
        const cfg = config.forward || {}
        this.url = cfg.url || ''
        this.token = cfg.token || ''
        this.locations = new Set(cfg.locations || [])
        this.retryMs = cfg.retryMs || RETRY_MS
        this.api = api
        this.fetch = fetchImpl
        this.now = now
        this.queue = []
        this.inFlight = 0 // the first events of the queue, being sent now
        this.conns = new Map() // locationId -> the connection its last events came with
        this.names = new Map() // locationId -> { at, value } or { at, pending }
        this.failures = 0
        this.dropped = 0
        this.timer = null
        this.sending = null
    }

    get enabled() {
        return Boolean(this.url && this.token && this.locations.size)
    }

    // Takes the events of one connection (events.js normalizeEvent), after their signature is
    // checked. Returns how many will be passed on.
    accept(conn, events) {
        if (!this.enabled) return 0
        const covered = new Set((conn.locations || []).map((l) => l.locationId))
        let taken = 0
        for (const e of events) {
            if (!this.locations.has(e.locationId) || !covered.has(e.locationId)) continue
            this.conns.set(e.locationId, conn)
            // A device was added, removed, renamed or moved: read the names again.
            if (e.kind === 'lifecycle') {
                this.names.delete(e.locationId)
                continue
            }
            this.queue.push({ ...e, time: e.time || new Date(this.now()).toISOString() })
            taken += 1
        }
        const excess = this.queue.length - MAX_QUEUE
        if (excess > 0) {
            // The oldest that aren't being sent go first.
            this.queue.splice(this.inFlight, excess)
            if (!this.dropped) log.warn('Forwarding is behind; dropping the oldest events', { max: MAX_QUEUE })
            this.dropped += excess
        }
        if (taken && !this.timer && !this.sending) this.sending = this.send()
        return taken
    }

    async send() {
        try {
            while (this.queue.length) {
                const batch = this.queue.slice(0, BATCH)
                this.inFlight = batch.length
                const events = await this.describe(batch)
                const response = await this.fetch(this.url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
                    body: JSON.stringify({ events }),
                    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
                })
                await response.body?.cancel()
                if (!response.ok) throw new Error(`status ${response.status}`)
                this.queue.splice(0, this.inFlight)
                this.inFlight = 0
                if (this.failures) log.info('Forwarding events works again', { failures: this.failures })
                this.failures = 0
            }
        } catch (error) {
            this.inFlight = 0
            const wait = this.retryMs[Math.min(this.failures, this.retryMs.length - 1)]
            if (!this.failures) log.warn('Forwarding events failed; trying again', { error: error.message, waiting: this.queue.length })
            this.failures += 1
            this.timer = setTimeout(() => {
                this.timer = null
                this.sending = this.send()
            }, wait)
            this.timer.unref?.()
        } finally {
            if (!this.timer) this.sending = null
        }
    }

    // The events as they are sent: SmartThings' own fields, and the names Ctrl- knows.
    async describe(batch) {
        const names = new Map()
        for (const locationId of new Set(batch.map((e) => e.locationId))) names.set(locationId, await this.namesOf(locationId))
        return batch.map((e) => {
            const n = names.get(e.locationId)
            const device = n.devices.get(e.deviceId)
            const out = {
                id: e.eventId || undefined, time: e.time, kind: e.kind, locationId: e.locationId, location: n.location,
                deviceId: e.deviceId, device: device?.label, room: device && n.rooms.get(device.roomId),
            }
            if (e.kind === 'device') Object.assign(out, { component: e.componentId, capability: e.capability, attribute: e.attribute, value: e.value, unit: e.unit })
            if (e.kind === 'health') out.value = e.status
            if (e.kind === 'mode') Object.assign(out, { modeId: e.modeId, value: n.modes.get(e.modeId) || e.modeId })
            return JSON.parse(JSON.stringify(out)) // without the undefined ones
        })
    }

    // The names of a location's devices, rooms and modes. Without them, events still go, unnamed.
    async namesOf(locationId) {
        const now = this.now()
        const known = this.names.get(locationId)
        if (known?.value && now - known.at < (known.value.complete ? NAMES_TTL_MS : NAMES_RETRY_MS)) return known.value
        if (known?.pending) return known.pending
        const conn = this.conns.get(locationId)
        const pending = this.readNames(conn, locationId, known?.value).then((value) => {
            this.names.set(locationId, { at: this.now(), value })
            return value
        })
        this.names.set(locationId, { at: now, pending })
        return pending
    }

    async readNames(conn, locationId, previous) {
        const [info, rooms, devices, modes] = await Promise.allSettled([
            this.api.location(conn, locationId), this.api.rooms(conn, locationId),
            this.api.devices(conn, locationId), this.api.modes(conn, locationId),
        ])
        const ok = (r) => r.status === 'fulfilled'
        if (![info, rooms, devices, modes].every(ok)) log.warn('Reading names for forwarded events failed', { location: locationId })
        return {
            complete: [info, rooms, devices, modes].every(ok),
            location: ok(info) ? info.value.name : previous?.location,
            rooms: ok(rooms) ? new Map(rooms.value.map((r) => [r.roomId, r.name])) : previous?.rooms || new Map(),
            devices: ok(devices) ? new Map(devices.value.map((d) => [d.deviceId, { label: d.label || d.name, roomId: d.roomId }])) : previous?.devices || new Map(),
            modes: ok(modes) ? new Map(modes.value.map((m) => [m.id, m.label || m.name])) : previous?.modes || new Map(),
        }
    }

    stop() {
        clearTimeout(this.timer)
        this.timer = null
    }
}
