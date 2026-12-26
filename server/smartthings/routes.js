// Routes for connecting SmartThings locations and for live location state and commands.
import express from 'express'
import { randomId, randomToken } from '../crypto.js'
import { log } from '../log.js'
import { requireUser } from '../auth.js'
import { EVENTS_PATH, isConfirmationUrl, parseEnvelope, verifyRequest } from './events.js'
import { LocationHub } from './hub.js'

const STATE_TTL_MS = 15 * 60e3
const ID = /^[0-9a-zA-Z-]{1,64}$/

function publicConnection(conn) {
    return {
        id: conn.id,
        provider: conn.provider,
        status: conn.status,
        created: conn.created,
        locations: (conn.locations || []).map((l) => ({ locationId: l.locationId, name: l.name })),
    }
}

function validCommands(list) {
    if (!Array.isArray(list) || list.length === 0 || list.length > 10) return false
    return list.every((c) => c && ID.test(c.component || 'main') && /^[\w.]{1,80}$/.test(c.capability || '') &&
        /^\w{1,60}$/.test(c.command || '') && (c.arguments === undefined || Array.isArray(c.arguments)) &&
        JSON.stringify(c.arguments || []).length < 2000)
}

export function smartThingsRouter({ store, config, hub, api, fixtures }) {
    const router = express.Router()
    const pendingStates = new Map() // OAuth state -> { userId, created }

    const fail = (res, error) => {
        const status = error.status && error.status < 500 ? error.status : 502
        res.status(status).json({ error: error.message })
    }

    // Best effort: stop SmartThings sending events for a connection that is going away.
    const unsubscribe = async (conn) => {
        if (conn.provider !== 'smartthings' || !conn.subscriptions?.at || !conn.installedAppId || conn.status === 'expired') return
        await api.deleteSubscriptions(conn).catch((error) => log.warn('Removing event subscriptions failed', { connection: conn.id, error: error.message }))
    }

    // ---- connecting ----
    router.get('/auth/smartthings/start', (req, res) => {
        if (!req.user) return res.redirect('/#/login')
        if (!api.configured) return res.redirect('/#/settings?error=' + encodeURIComponent('SmartThings is not configured on this server.'))
        for (const [key, value] of pendingStates) if (Date.now() - value.created > STATE_TTL_MS) pendingStates.delete(key)
        const state = randomToken(16)
        pendingStates.set(state, { userId: req.user.id, created: Date.now() })
        res.redirect(api.authorizeUrl(state))
    })

    router.get('/auth/smartthings/callback', async (req, res) => {
        const back = (params) => res.redirect('/#/settings?' + new URLSearchParams(params))
        const pending = pendingStates.get(String(req.query.state || ''))
        pendingStates.delete(String(req.query.state || ''))
        if (!pending || Date.now() - pending.created > STATE_TTL_MS) return back({ error: 'The sign-in link expired. Try again.' })
        if (req.query.error) return back({ error: `SmartThings: ${req.query.error_description || req.query.error}` })
        const user = store.user(pending.userId)
        if (!user || !req.query.code) return back({ error: 'SmartThings did not return an authorization code.' })
        try {
            const tokens = await api.exchangeCode(String(req.query.code))
            const conn = { id: randomId(), provider: 'smartthings', created: Date.now(), scope: tokens.scope || '' }
            api.applyTokens(conn, tokens)
            // An API_ONLY authorization is tied to one location (its installed app). Fall back to
            // every listed location if the installed app can't be read.
            let ids = []
            if (conn.installedAppId) {
                try {
                    const installed = await api.installedApp(conn, conn.installedAppId)
                    if (installed.locationId) ids = [installed.locationId]
                } catch (error) {
                    log.warn('Reading the installed app failed', { error: error.message })
                }
            }
            if (!ids.length) ids = (await api.locations(conn)).map((l) => l.locationId)
            conn.locations = []
            for (const id of ids) {
                const l = await api.location(conn, id).catch(() => ({ locationId: id, name: id }))
                conn.locations.push({ locationId: id, name: l.name, latitude: l.latitude ?? null, longitude: l.longitude ?? null, timeZoneId: l.timeZoneId || null })
            }
            if (!conn.locations.length) return back({ error: 'No location was shared with Ctrl-.' })
            // Replace this user's older connections to the same locations.
            const replaced = (user.connections || []).filter((c) => c.locations.some((l) => ids.includes(l.locationId)))
            user.connections = (user.connections || []).filter((c) => !replaced.includes(c))
            user.connections.push(conn)
            store.save()
            for (const id of ids) hub.get(id).lastMeta = 0
            log.info('SmartThings location connected', { userId: user.id, locations: ids })
            back({ connected: conn.locations.map((l) => l.name).join(', ') })
            // In the background: throttled subscribing can take minutes (the location polls
            // every 10 s meanwhile).
            for (const old of replaced) if (old.installedAppId !== conn.installedAppId) await unsubscribe(old)
            if (config.smartthings.push) await hub.ensureSubscriptions(conn)
        } catch (error) {
            log.error('SmartThings connect failed', { error: error.message })
            back({ error: error.message })
        }
    })

    router.get('/api/fixtures', requireUser, (req, res) => {
        res.json(fixtures.list().map((l) => ({ fixture: l.fixture, locationId: l.locationId, name: l.name })))
    })

    // Adds a fixture location (e.g. the demo home) as if it were a SmartThings connection.
    router.post('/api/connections/fixture', requireUser, (req, res) => {
        const loc = fixtures.list().find((l) => l.fixture === req.body?.fixture)
        if (!loc) return res.status(404).json({ error: 'Unknown fixture.' })
        const user = req.user
        user.connections = (user.connections || []).filter((c) => !c.locations.some((l) => l.locationId === loc.locationId))
        const conn = {
            id: randomId(), provider: 'fixture', status: 'ok', created: Date.now(), refreshedAt: Date.now(),
            locations: [{ locationId: loc.locationId, name: loc.name, latitude: loc.latitude ?? null, longitude: loc.longitude ?? null, timeZoneId: loc.timeZoneId || null }],
        }
        user.connections.push(conn)
        store.save()
        res.json(publicConnection(conn))
    })

    router.get('/api/connections', requireUser, (req, res) => {
        res.json((req.user.connections || []).map(publicConnection))
    })

    router.delete('/api/connections/:id', requireUser, (req, res) => {
        const conn = req.user.connections.find((c) => c.id === req.params.id)
        if (!conn) return res.status(404).json({ error: 'No such connection.' })
        req.user.connections = req.user.connections.filter((c) => c !== conn)
        store.save()
        unsubscribe(conn)
        res.json({ ok: true })
    })

    // ---- live state (long-poll) ----
    router.get('/api/locations/:loc/state', requireUser, async (req, res) => {
        const locationId = req.params.loc
        if (!hub.userConnection(req.user, locationId)) return res.status(404).json({ error: 'Location not connected.', code: 'not-connected' })
        const since = Number(req.query.since) || 0
        const epoch = String(req.query.epoch || '')
        const loc = hub.get(locationId)
        hub.watch(loc)
        try {
            if (!loc.lastPoll) await hub.poll(loc)
            if (req.query.wait && epoch === loc.epoch && loc.version <= since && !loc.error) {
                await hub.wait(loc, since, config.longPollMs, res)
            }
            if (res.writableEnded || res.destroyed) return
            res.set('Cache-Control', 'no-store')
            res.json(hub.snapshot(loc, since, epoch))
        } catch (error) {
            fail(res, error)
        }
    })

    router.post('/api/locations/:loc/devices/:device/commands', requireUser, async (req, res) => {
        const commands = req.body?.commands
        if (!validCommands(commands)) return res.status(400).json({ error: 'Invalid commands.' })
        try {
            await hub.command(req.user, req.params.loc, req.params.device, commands)
            log.info('Command sent', { device: req.params.device, commands: commands.map((c) => `${c.capability}.${c.command}`) })
            res.json({ ok: true })
        } catch (error) {
            log.warn('Command failed', { device: req.params.device, error: error.message })
            fail(res, error)
        }
    })

    router.post('/api/locations/:loc/scenes/:scene/execute', requireUser, async (req, res) => {
        try {
            await hub.executeScene(req.user, req.params.loc, req.params.scene)
            res.json({ ok: true })
        } catch (error) {
            fail(res, error)
        }
    })

    router.put('/api/locations/:loc/mode', requireUser, async (req, res) => {
        try {
            await hub.setMode(req.user, req.params.loc, String(req.body?.modeId || ''))
            res.json({ ok: true })
        } catch (error) {
            fail(res, error)
        }
    })

    return router
}

// The app's target URL: SmartThings pushes subscribed events here. Mounted before the JSON
// body parser because the signature covers the raw body. Every request gets a 200, so
// SmartThings doesn't retry what Ctrl- chose to ignore.
export function smartThingsEventsRouter({ config, hub, keys, forwarder, fetchImpl = globalThis.fetch }) {
    const router = express.Router()
    // The request target SmartThings signs is the target URL's path, whatever a proxy does.
    const signedPath = new URL(config.smartthings.eventsUrl).pathname

    router.post(EVENTS_PATH, express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
        let body
        try {
            body = JSON.parse(rawBody.toString('utf8'))
        } catch {
            log.debug('Ignored an unreadable SmartThings event request')
            return res.json({})
        }
        const envelope = parseEnvelope(body)
        const verify = () => verifyRequest({ method: req.method, path: signedPath, headers: req.headers, rawBody, keys })

        if (envelope.type === 'PING') return res.json({ pingData: { challenge: envelope.challenge } })

        if (envelope.type === 'CONFIRMATION') {
            res.json({})
            // Fetching the URL is what confirms the target. Only SmartThings' own https URLs are
            // fetched, so an unsigned request can't make the server call anything else; the
            // signature result is logged to show whether verification works with this app.
            if (!isConfirmationUrl(envelope.confirmationUrl)) {
                log.warn('Ignored a SmartThings confirmation with an unexpected URL')
                return
            }
            const check = await verify()
            try {
                const response = await fetchImpl(envelope.confirmationUrl)
                log.info('SmartThings target URL confirmed', { appId: envelope.appId, status: response.status, signed: check.ok, ...(check.ok ? {} : { reason: check.reason }) })
            } catch (error) {
                log.warn('Confirming the SmartThings target URL failed', { appId: envelope.appId, error: error.message })
                return
            }
            // Subscriptions made before the target existed may never deliver: make them again.
            // Only for a signed request, so nobody else can make the server churn subscriptions.
            if (check.ok && config.smartthings.push) await hub.resubscribeAll()
            return
        }

        if (envelope.type === 'EVENT') {
            // Unknown installed apps are dropped before any key is fetched.
            const conn = hub.connectionByInstalledApp(envelope.installedAppId)
            if (!conn) {
                log.debug('Ignored SmartThings events for an unknown installed app')
                return res.json({ eventData: {} })
            }
            const check = await verify()
            if (!check.ok) {
                log.warn('Ignored SmartThings events with a bad signature', { connection: conn.id, reason: check.reason })
                return res.json({ eventData: {} })
            }
            const applied = hub.applyEvents(conn, envelope.events)
            const forwarded = forwarder ? forwarder.accept(conn, envelope.events) : 0
            log.debug('SmartThings events', { connection: conn.id, received: envelope.events.length, applied, forwarded })
            return res.json({ eventData: {} })
        }

        res.json({})
    })
    return router
}

// Subscribes existing SmartThings connections without current event subscriptions (new
// installs, failed attempts, connections made before push existed or with an older set of
// subscriptions): shortly after start and then every 6 hours.
export function startPushSubscriptions({ config, hub, api }) {
    const run = async () => {
        if (!api.configured || !config.smartthings.push) return
        await hub.resubscribeAll((conn) => !LocationHub.subscribed(conn))
    }
    const timer = setInterval(run, 6 * 3600e3)
    timer.unref()
    setTimeout(run, 5e3).unref()
}

// Refreshes SmartThings tokens that haven't been used for a week, so refresh tokens
// (valid 30 days) never lapse on rarely viewed locations.
export function startTokenKeepAlive({ store, api }) {
    const run = async () => {
        if (!api.configured) return
        for (const user of store.allUsers()) {
            for (const conn of user.connections || []) {
                if (conn.provider !== 'smartthings' || conn.status === 'expired') continue
                if (Date.now() - (conn.refreshedAt || 0) < 7 * 86400e3) continue
                await api.refresh(conn).catch((error) => log.warn('Keep-alive refresh failed', { connection: conn.id, error: error.message }))
            }
        }
    }
    const timer = setInterval(run, 6 * 3600e3)
    timer.unref()
    setTimeout(run, 60e3).unref()
}
