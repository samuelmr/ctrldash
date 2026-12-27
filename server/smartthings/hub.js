// LocationHub keeps the live state of each SmartThings location in memory.
//
// * A location is polled (one bulk devices call with status and health) only while some
//   client is watching it; it goes idle after IDLE_AFTER_MS without watchers.
// * Every change bumps the location's version; each device remembers the version it last
//   changed in, so clients fetch only what changed since their version (long-poll, D2).
// * After a command the device is re-read a few times to pick up the reported state quickly.
// * With push, SmartThings sends device events for each subscribed connection; they enter
//   through the same applyOne path as polling, so the long-poll contract is unchanged. While a
//   location has a subscribed connection, polling slows to a resync every PUSH_RESYNC_MS and a
//   command gets one re-read. Events live in memory only (never on disk or in the info log).
// * After a failed poll the location is left alone for a while (backoffMs), whoever asks: nothing
//   but a user's own command, scene or mode change calls SmartThings for it until then.
import crypto from 'node:crypto'
import { log } from '../log.js'
import { capabilityRequest, SUBSCRIPTION_VERSION, subscriptionRequests, TILE_CAPABILITIES } from './events.js'
import { applyStatus, ignoredCapability, normalizeDevice } from './normalize.js'

const META_EVERY_MS = 5 * 60e3
const MODE_EVERY_MS = 30e3
const REFRESH_AFTER_COMMAND_MS = [700, 2500, 6000]
const REFRESH_AFTER_COMMAND_PUSH_MS = [6000]
// Subscriptions per installed app (health, mode, lifecycle and one per capability): SmartThings
// refuses the 41st with 422 "subscription limit exceeded" (seen live on 2026-11-03). Tile
// capabilities go first; the rest are left to the resync. A refusal still ends the run, in case
// the limit changes.
const MAX_SUBSCRIPTIONS = 40
// Consecutive 429 answers tolerated for one subscription before giving up (with the backoff,
// about five minutes).
const SUBSCRIBE_RETRIES = 8
// Wait after a failed poll: doubles with each failure in a row, up to the maximum.
const BACKOFF_FIRST_MS = 10e3
const BACKOFF_MAX_MS = 5 * 60e3
// Over the quota (402, the account is blocked) or throttled (429): at least this long, or what
// Retry-After says, within reason.
const QUOTA_BACKOFF_MS = 15 * 60e3
const QUOTA_BACKOFF_MAX_MS = 24 * 3600e3
const NOT_RESPONDING = 'SmartThings is not responding.'

const quotaError = (error) => error.status === 402 || error.status === 429

function backoffMs(failures, error) {
    if (quotaError(error)) return Math.min(QUOTA_BACKOFF_MAX_MS, Math.max(QUOTA_BACKOFF_MS, (error.retryAfter || 0) * 1000))
    return Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (failures - 1))
}

export class LocationHub {
    constructor({ store, config, providers }) {
        this.store = store
        this.config = config
        this.providers = providers // { smartthings, fixture }
        this.locations = new Map()
    }

    // Waits between throttled SmartThings requests (tests replace it).
    pause(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms).unref?.())
    }

    // Runs a subscription request, waiting and retrying while SmartThings answers 429: it
    // throttles bursts (about 36 requests per installed app, seen live on 2026-11-03).
    async unthrottled(conn, request) {
        for (let attempt = 0; ; attempt++) {
            try {
                return await request()
            } catch (error) {
                if (error.status !== 429 || attempt >= SUBSCRIBE_RETRIES) throw error
                const ms = error.retryAfter ? error.retryAfter * 1000 : Math.min(60e3, 5e3 * 2 ** attempt)
                log.debug('SmartThings throttled subscribing; waiting', { connection: conn.id, ms })
                await this.pause(ms)
            }
        }
    }

    provider(conn) {
        return conn.provider === 'fixture' ? this.providers.fixture : this.providers.smartthings
    }

    // ---- access control ----
    static connectionCovers(conn, locationId) {
        return conn.status !== 'expired' && (conn.locations || []).some((l) => l.locationId === locationId)
    }

    userConnection(user, locationId) {
        return (user.connections || []).find((c) => LocationHub.connectionCovers(c, locationId)) || null
    }

    connectionsFor(locationId) {
        const out = []
        for (const user of this.store.allUsers()) {
            for (const conn of user.connections || []) if (LocationHub.connectionCovers(conn, locationId)) out.push(conn)
        }
        // Freshest token first.
        return out.sort((a, b) => (b.refreshedAt || 0) - (a.refreshedAt || 0))
    }

    // ---- state ----
    get(locationId) {
        let loc = this.locations.get(locationId)
        if (!loc) {
            loc = {
                id: locationId,
                epoch: crypto.randomBytes(4).toString('hex'),
                version: 0,
                metaVersion: 0,
                raw: new Map(),
                devices: new Map(), // deviceId -> { v, json, data }
                removed: new Map(), // deviceId -> v
                info: null,
                rooms: [],
                scenes: [],
                modes: [],
                mode: null,
                lastPoll: 0,
                lastMeta: 0,
                lastMode: 0,
                lastWatched: 0,
                timer: null,
                polling: null,
                waiters: new Set(),
                error: null,
                failures: 0, // failed polls in a row
                failedAt: 0, // time of the last one
                retryAt: 0, // no polls before this
                lastConn: null, // id of the connection that last worked
            }
            this.locations.set(locationId, loc)
        }
        return loc
    }

    watch(loc) {
        loc.lastWatched = Date.now()
        if (!loc.timer && !loc.polling) this.schedule(loc, this.interval(loc))
    }

    // Some connection to the location has live event subscriptions.
    pushActive(loc) {
        return this.connectionsFor(loc.id).some((c) => c.provider === 'smartthings' && LocationHub.subscribed(c))
    }

    // The connection has current event subscriptions (older marker versions don't count).
    static subscribed(conn) {
        return Boolean(conn.subscriptions?.at) && conn.subscriptions.v === SUBSCRIPTION_VERSION
    }

    interval(loc) {
        return this.pushActive(loc) ? this.config.pushResyncMs : this.config.pollIntervalMs
    }

    // Milliseconds until SmartThings may be polled again after a failure (0: now).
    backoffLeft(loc) {
        return Math.max(0, loc.retryAt - Date.now())
    }

    // The location was connected (again): forget earlier failures and read everything anew.
    connected(locationId) {
        const loc = this.get(locationId)
        Object.assign(loc, { lastMeta: 0, failures: 0, failedAt: 0, retryAt: 0 })
        if (loc.timer) this.schedule(loc, this.interval(loc))
    }

    schedule(loc, delay) {
        clearTimeout(loc.timer)
        loc.timer = setTimeout(async () => {
            loc.timer = null
            if (Date.now() - loc.lastWatched > this.config.idleAfterMs) return
            if (!this.backoffLeft(loc)) await this.poll(loc)
            this.schedule(loc, this.backoffLeft(loc) || this.interval(loc))
        }, Math.max(delay, this.backoffLeft(loc)))
        loc.timer.unref?.()
    }

    bump(loc) {
        loc.version += 1
        return loc.version
    }

    notify(loc) {
        for (const w of loc.waiters) w()
        loc.waiters.clear()
    }

    // Reads the location from SmartThings, unless a recent failure says to wait (loc.error then
    // still tells what is wrong).
    poll(loc) {
        if (loc.polling) return loc.polling
        if (this.backoffLeft(loc)) return Promise.resolve()
        loc.polling = this.pollNow(loc).finally(() => {
            loc.polling = null
        })
        return loc.polling
    }

    async pollNow(loc) {
        const conns = this.connectionsFor(loc.id)
        if (!conns.length) {
            loc.error = 'reconnect'
            return
        }
        // The connection that last worked goes first, so that one whose account is blocked isn't
        // tried on every poll when another user's connection works.
        conns.sort((a, b) => (b.id === loc.lastConn) - (a.id === loc.lastConn))
        const hadError = loc.error
        let lastError = null
        for (const conn of conns) {
            const api = this.provider(conn)
            try {
                const now = Date.now()
                let metaChanged = false
                // First, so that when SmartThings refuses, this is the only call.
                const rawDevices = await api.devices(conn, loc.id)
                let changed = this.applyDevices(loc, rawDevices)
                if (now - loc.lastMeta > META_EVERY_MS) {
                    const [info, rooms, scenes, modes] = await Promise.allSettled([
                        api.location(conn, loc.id), api.rooms(conn, loc.id), api.scenes(conn, loc.id), api.modes(conn, loc.id),
                    ])
                    const meta = {
                        info: info.status === 'fulfilled' ? pickLocation(info.value) : loc.info,
                        rooms: rooms.status === 'fulfilled' ? rooms.value.map((r) => ({ roomId: r.roomId, name: r.name })) : loc.rooms,
                        scenes: scenes.status === 'fulfilled' ? scenes.value.map(pickScene) : loc.scenes,
                        modes: modes.status === 'fulfilled' ? modes.value.map((m) => ({ id: m.id, label: m.label || m.name })) : loc.modes,
                    }
                    if (JSON.stringify(meta) !== JSON.stringify({ info: loc.info, rooms: loc.rooms, scenes: loc.scenes, modes: loc.modes })) {
                        Object.assign(loc, meta)
                        metaChanged = true
                    }
                    loc.lastMeta = now
                }
                if (loc.modes.length && now - loc.lastMode > MODE_EVERY_MS) {
                    try {
                        const m = await api.currentMode(conn, loc.id)
                        const mode = m && m.id ? { id: m.id, label: m.label || m.name } : null
                        if (JSON.stringify(mode) !== JSON.stringify(loc.mode)) {
                            loc.mode = mode
                            metaChanged = true
                        }
                    } catch (error) {
                        log.debug('Reading the location mode failed', { location: loc.id, error: error.message })
                    }
                    loc.lastMode = now
                }
                if (metaChanged) {
                    // Room names are part of the devices' data.
                    changed = this.applyDevices(loc, [...loc.raw.values()]) || changed
                    // A version of its own: a client may already have the devices' version.
                    loc.metaVersion = this.bump(loc)
                }
                if (loc.failures) log.info('Polling a location works again', { location: loc.id, failures: loc.failures })
                Object.assign(loc, { error: null, failures: 0, failedAt: 0, retryAt: 0, lastConn: conn.id })
                loc.lastPoll = Date.now()
                if (changed || metaChanged || hadError) this.notify(loc)
                if (this.pushActive(loc)) log.info('Location resynced', { location: loc.id, changed: changed || metaChanged })
                else log.debug('Location polled', { location: loc.id, changed: changed || metaChanged })
                return
            } catch (error) {
                // Being over the quota asks for the longest wait, whatever the other connections say.
                if (!lastError || quotaError(error) || !quotaError(lastError)) lastError = error
                log.warn('Polling a location failed', { location: loc.id, connection: conn.id, error: error.message })
            }
        }
        loc.failures += 1
        loc.failedAt = Date.now()
        const wait = backoffMs(loc.failures, lastError)
        loc.retryAt = loc.failedAt + wait
        log.warn('Leaving SmartThings alone for a while', { location: loc.id, failures: loc.failures, seconds: Math.round(wait / 1000) })
        loc.error = lastError.code === 'reconnect' ? 'reconnect' : NOT_RESPONDING
        if (loc.error !== hadError) this.notify(loc)
    }

    applyDevices(loc, rawDevices) {
        const roomNames = Object.fromEntries(loc.rooms.map((r) => [r.roomId, r.name]))
        const seen = new Set()
        let version = 0
        const next = () => version || (version = this.bump(loc))
        for (const raw of rawDevices) {
            seen.add(raw.deviceId)
            loc.raw.set(raw.deviceId, raw)
            if (this.applyOne(loc, raw, roomNames, next)) continue
        }
        for (const id of [...loc.devices.keys()]) {
            if (!seen.has(id)) {
                loc.devices.delete(id)
                loc.raw.delete(id)
                loc.removed.set(id, next())
            }
        }
        return version > 0
    }

    applyOne(loc, raw, roomNames, nextVersion) {
        const data = normalizeDevice(raw, roomNames)
        const json = JSON.stringify(data)
        const prev = loc.devices.get(raw.deviceId)
        if (prev && prev.json === json) return false
        loc.devices.set(raw.deviceId, { v: nextVersion(), json, data })
        loc.removed.delete(raw.deviceId)
        return true
    }

    async refreshDevice(loc, conn, deviceId) {
        const raw = loc.raw.get(deviceId)
        if (!raw || this.backoffLeft(loc)) return
        const api = this.provider(conn)
        try {
            const [status, health] = await Promise.all([api.deviceStatus(conn, deviceId), api.deviceHealth(conn, deviceId).catch(() => null)])
            applyStatus(raw, status)
            if (health && health.state) raw.healthState = { state: health.state }
            const roomNames = Object.fromEntries(loc.rooms.map((r) => [r.roomId, r.name]))
            if (this.applyOne(loc, raw, roomNames, () => this.bump(loc))) this.notify(loc)
        } catch (error) {
            log.warn('Refreshing a device failed', { device: deviceId, error: error.message })
        }
    }

    // ---- push events ----
    connectionByInstalledApp(installedAppId) {
        if (!installedAppId) return null
        for (const user of this.store.allUsers()) {
            for (const conn of user.connections || []) {
                if (conn.provider === 'smartthings' && conn.status !== 'expired' && conn.installedAppId === installedAppId) return conn
            }
        }
        return null
    }

    // Applies pushed events (events.js normalizeEvent) from one connection. Events for
    // locations the connection doesn't cover, or that aren't loaded yet, are dropped: the
    // first poll reads everything anyway. Returns the number of events that changed state.
    applyEvents(conn, events) {
        const covered = new Set((conn.locations || []).map((l) => l.locationId))
        const touched = new Set()
        let applied = 0
        for (const e of events) {
            if (!covered.has(e.locationId)) continue
            const loc = this.locations.get(e.locationId)
            if (!loc || !loc.lastPoll) continue
            if (e.kind === 'lifecycle') {
                // A device was added, removed, renamed or moved: read the whole location.
                loc.lastMeta = 0
                this.poll(loc)
                continue
            }
            if (e.kind === 'mode') {
                const mode = loc.modes.find((m) => m.id === e.modeId)
                if (!mode) {
                    loc.lastMeta = 0
                    this.poll(loc)
                } else if (loc.mode?.id !== mode.id) {
                    loc.mode = mode
                    loc.metaVersion = this.bump(loc)
                    loc.lastMode = Date.now()
                    touched.add(loc)
                    applied += 1
                }
                continue
            }
            const raw = loc.raw.get(e.deviceId)
            if (!raw) continue
            if (e.kind === 'health') {
                raw.healthState = { state: e.status }
            } else if (e.kind === 'device') {
                const component = (raw.components || []).find((c) => c.id === e.componentId)
                const cap = (component?.capabilities || []).find((c) => c.id === e.capability)
                if (!cap) continue
                const unit = e.unit || cap.status?.[e.attribute]?.unit
                cap.status = { ...cap.status, [e.attribute]: { value: e.value, ...(unit ? { unit } : {}), ...(e.time ? { timestamp: e.time } : {}) } }
            } else {
                continue
            }
            const roomNames = Object.fromEntries(loc.rooms.map((r) => [r.roomId, r.name]))
            if (this.applyOne(loc, raw, roomNames, () => this.bump(loc))) {
                touched.add(loc)
                applied += 1
            }
        }
        for (const loc of touched) this.notify(loc)
        return applied
    }

    // (Re)creates the event subscriptions of a SmartThings connection and records the outcome
    // on it (the only stored push data): { v, at, capabilities } when events will arrive,
    // { failedAt, error } otherwise. One run per connection at a time; with throttling a run
    // can take minutes, and the location keeps polling every 10 s until it ends.
    ensureSubscriptions(conn) {
        if (conn.provider !== 'smartthings' || conn.status === 'expired') return Promise.resolve(false)
        this.subscribing = this.subscribing || new Map()
        if (!this.subscribing.has(conn.id)) {
            this.subscribing.set(conn.id, this.subscribeNow(conn).finally(() => this.subscribing.delete(conn.id)))
        }
        return this.subscribing.get(conn.id)
    }

    async subscribeNow(conn) {
        const api = this.providers.smartthings
        delete conn.subscriptions
        try {
            if (!conn.installedAppId) throw new Error('The connection has no installed app id.')
            await this.unthrottled(conn, () => api.deleteSubscriptions(conn))
            let capabilities = []
            const skipped = []
            let used = 0
            for (const l of conn.locations || []) {
                // Health, mode and lifecycle: wanted, but device events work without them.
                for (const body of subscriptionRequests(l.locationId)) {
                    try {
                        await this.unthrottled(conn, () => api.createSubscription(conn, body))
                        used += 1
                    } catch (error) {
                        skipped.push(body.sourceType)
                        log.warn('Subscribing to SmartThings events failed', { connection: conn.id, type: body.sourceType, error: error.message })
                    }
                }
                const done = await this.subscribePerCapability(conn, l.locationId, MAX_SUBSCRIPTIONS - used, capabilities.length)
                used += done.length
                capabilities = capabilities.concat(done)
            }
            conn.subscriptions = { v: SUBSCRIPTION_VERSION, at: Date.now(), capabilities, ...(skipped.length ? { skipped } : {}) }
            log.info('SmartThings events subscribed', {
                connection: conn.id, locations: (conn.locations || []).map((l) => l.locationId),
                capabilities: capabilities.length, ...(skipped.length ? { skipped } : {}),
            })
        } catch (error) {
            conn.subscriptions = { failedAt: Date.now(), error: error.message }
            log.warn('SmartThings event subscriptions failed; polling instead', { connection: conn.id, error: error.message })
        }
        this.store.save()
        return Boolean(conn.subscriptions.at)
    }

    // Subscribes every SmartThings connection that `which` selects (default: all), one at a time.
    async resubscribeAll(which = () => true) {
        for (const user of this.store.allUsers()) {
            for (const conn of user.connections || []) {
                if (conn.provider === 'smartthings' && conn.status !== 'expired' && which(conn)) await this.ensureSubscriptions(conn)
            }
        }
    }

    // One subscription per capability in the location, up to `room`: those the tiles render
    // first, then the rest; the most common first within each group.
    // `offset` keeps subscription names unique across the connection's locations.
    async subscribePerCapability(conn, locationId, room, offset = 0) {
        const api = this.providers.smartthings
        const loc = this.locations.get(locationId)
        const rawDevices = loc && loc.raw.size ? [...loc.raw.values()] : await api.devices(conn, locationId)
        const counts = new Map()
        for (const raw of rawDevices) {
            const ids = new Set((raw.components || []).flatMap((c) => (c.capabilities || []).map((cap) => cap.id)))
            for (const id of ids) if (!ignoredCapability(id)) counts.set(id, (counts.get(id) || 0) + 1)
        }
        const rank = (id) => (TILE_CAPABILITIES.has(id) ? 0 : 1)
        const wanted = [...counts].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id)
        const done = []
        for (const id of wanted.slice(0, Math.max(0, room))) {
            try {
                await this.unthrottled(conn, () => api.createSubscription(conn, capabilityRequest(locationId, id, `ctrlCap${offset + done.length}`)))
                done.push(id)
            } catch (error) {
                if (!(error.status >= 400 && error.status < 500)) throw error
                log.warn('Subscribing to a capability failed', { connection: conn.id, capability: id, error: error.message })
                break // the per-app limit, or throttled for too long
            }
        }
        if (!done.length) throw new Error('No capability subscription was accepted.')
        if (done.length < wanted.length) log.info('Some capabilities are left to the resync', { connection: conn.id, subscribed: done.length, total: wanted.length })
        return done
    }

    // ---- client API ----
    snapshot(loc, since, epoch) {
        const full = !since || epoch !== loc.epoch
        const out = { epoch: loc.epoch, version: loc.version, full, error: loc.error }
        if (full || loc.metaVersion > since) {
            Object.assign(out, { location: loc.info, rooms: loc.rooms, scenes: loc.scenes, modes: loc.modes, mode: loc.mode })
        }
        out.devices = []
        for (const d of loc.devices.values()) if (full || d.v > since) out.devices.push(d.data)
        if (!full) out.removed = [...loc.removed].filter(([, v]) => v > since).map(([id]) => id)
        return out
    }

    // Resolves on the next change, after `ms`, or when the client goes away (res 'close'). Also
    // waits while the location has an error, so clients don't ask again and again.
    wait(loc, since, ms, res) {
        if (loc.version > since) return Promise.resolve()
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer)
                loc.waiters.delete(done)
                resolve()
            }
            const timer = setTimeout(done, ms)
            loc.waiters.add(done)
            res.on('close', done)
        })
    }

    async command(user, locationId, deviceId, commands) {
        const conn = this.userConnection(user, locationId)
        if (!conn) throw Object.assign(new Error('No access to this location.'), { status: 403 })
        const loc = this.get(locationId)
        if (!loc.lastPoll) await this.poll(loc)
        if (!loc.lastPoll) throw new Error(NOT_RESPONDING)
        if (!loc.devices.has(deviceId)) throw Object.assign(new Error('Unknown device.'), { status: 404 })
        await this.provider(conn).command(conn, deviceId, commands)
        for (const delay of this.pushActive(loc) ? REFRESH_AFTER_COMMAND_PUSH_MS : REFRESH_AFTER_COMMAND_MS) {
            setTimeout(() => this.refreshDevice(loc, conn, deviceId), delay).unref?.()
        }
    }

    async executeScene(user, locationId, sceneId) {
        const conn = this.userConnection(user, locationId)
        if (!conn) throw Object.assign(new Error('No access to this location.'), { status: 403 })
        const loc = this.get(locationId)
        if (!loc.scenes.some((s) => s.sceneId === sceneId)) throw Object.assign(new Error('Unknown scene.'), { status: 404 })
        await this.provider(conn).executeScene(conn, sceneId)
        setTimeout(() => this.poll(loc), 2500).unref?.()
    }

    async setMode(user, locationId, modeId) {
        const conn = this.userConnection(user, locationId)
        if (!conn) throw Object.assign(new Error('No access to this location.'), { status: 403 })
        const loc = this.get(locationId)
        await this.provider(conn).setMode(conn, locationId, modeId)
        const mode = loc.modes.find((m) => m.id === modeId)
        if (mode) {
            loc.mode = mode
            loc.metaVersion = this.bump(loc)
            this.notify(loc)
        }
    }
}

function pickLocation(l) {
    return {
        locationId: l.locationId,
        name: l.name,
        latitude: l.latitude ?? null,
        longitude: l.longitude ?? null,
        timeZoneId: l.timeZoneId || null,
        temperatureScale: l.temperatureScale || 'C',
    }
}

function pickScene(s) {
    return { sceneId: s.sceneId, name: s.sceneName || s.name, icon: s.sceneIcon || null, color: s.sceneColor || null }
}
