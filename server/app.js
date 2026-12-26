// Express application: static client, auth, SmartThings, dashboards, integrations, widgets.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import express from 'express'
import { authRouter, csrfGuard, sessionMiddleware } from './auth.js'
import { createCipher } from './crypto.js'
import { dashboardsRouter } from './dashboards.js'
import { integrationsRouter, publicIntegration } from './integrations.js'
import { log } from './log.js'
import { SmartThingsApi } from './smartthings/api.js'
import { EventForwarder } from './forward.js'
import { FixtureApi } from './smartthings/fixtures.js'
import { LocationHub } from './smartthings/hub.js'
import { KeyResolver } from './smartthings/events.js'
import { smartThingsEventsRouter, smartThingsRouter, startPushSubscriptions, startTokenKeepAlive } from './smartthings/routes.js'
import { Store } from './store.js'
import { Spotify, widgetsRouter } from './widgets.js'

const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://i.scdn.co https://*.spotifycdn.com; " +
        "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'",
}

// Cache-busting token for the client files (old Safari caches aggressively).
function assetVersion(dir) {
    const hash = crypto.createHash('sha1')
    const walk = (d) => {
        for (const name of fs.readdirSync(d).sort()) {
            const p = path.join(d, name)
            if (fs.statSync(p).isDirectory()) walk(p)
            else hash.update(name).update(fs.readFileSync(p))
        }
    }
    walk(dir)
    return hash.digest('hex').slice(0, 10)
}

export function createApp(config, { fetchImpl = globalThis.fetch, store: givenStore } = {}) {
    if (!config.secretKey) {
        if (process.env.NODE_ENV === 'production') throw new Error('SECRET_KEY must be set in production.')
        log.warn('SECRET_KEY is not set; using an insecure development key.')
    }
    const store = givenStore || Store.open(config.dataDir)
    const cipher = createCipher(config.secretKey || 'ctrldash-development-key')
    const api = new SmartThingsApi({ config, store, cipher, fetchImpl })
    const fixtures = new FixtureApi({ dir: config.fixturesDir, names: config.fixtures })
    const hub = new LocationHub({ store, config, providers: { smartthings: api, fixture: fixtures } })
    const spotify = new Spotify({ config, store, cipher, fetchImpl })
    const keys = new KeyResolver({ baseUrl: config.smartthings.keyUrl, fetchImpl })
    const forwarder = new EventForwarder({ config, api, fetchImpl })

    const app = express()
    app.disable('x-powered-by')
    app.set('trust proxy', config.trustProxy)
    app.use((req, res, next) => {
        res.set(SECURITY_HEADERS)
        next()
    })
    // SmartThings event pushes: before the JSON parser (signed raw body) and sessions.
    app.use(smartThingsEventsRouter({ config, hub, keys, forwarder, fetchImpl }))
    app.use(express.json({ limit: '1mb' }))
    app.use(sessionMiddleware(store))
    app.use('/api', csrfGuard)

    app.get('/api/me', (req, res) => {
        res.set('Cache-Control', 'no-store')
        if (!req.user) return res.json({ user: null, allowSignup: config.allowSignup })
        const u = req.user
        res.json({
            user: { id: u.id, username: u.username },
            settings: u.settings || {},
            connections: (u.connections || []).map((c) => ({
                id: c.id, provider: c.provider, status: c.status,
                locations: (c.locations || []).map((l) => ({ locationId: l.locationId, name: l.name, latitude: l.latitude, longitude: l.longitude })),
            })),
            integrations: (u.integrations || []).map(publicIntegration),
            smartthingsConfigured: api.configured,
            spotifyConfigured: spotify.configured,
            fixtures: fixtures.list().map((l) => ({ fixture: l.fixture, name: l.name, locationId: l.locationId })),
        })
    })

    app.put('/api/settings', (req, res) => {
        if (!req.user) return res.status(401).json({ error: 'Sign in first.' })
        const s = req.body || {}
        req.user.settings = {
            decimalComma: typeof s.decimalComma === 'boolean' ? s.decimalComma : undefined,
            homeDashboard: typeof s.homeDashboard === 'string' ? s.homeDashboard.slice(0, 64) : undefined,
        }
        store.save()
        res.json(req.user.settings)
    })

    app.use(authRouter({ store, config }))
    app.use(smartThingsRouter({ store, config, hub, api, fixtures }))
    app.use(dashboardsRouter({ store }))
    app.use(integrationsRouter({ store, cipher, config, spotify }))
    app.use(widgetsRouter({ cipher, spotify, fetchImpl }))

    app.get('/api/health', (req, res) => res.json({ ok: true }))
    app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }))

    // Client
    const version = assetVersion(config.publicDir)
    const indexHtml = () => fs.readFileSync(path.join(config.publicDir, 'index.html'), 'utf8').replaceAll('{{v}}', version)
    let cachedIndex = indexHtml()
    const sendIndex = (req, res) => {
        if (process.env.NODE_ENV !== 'production') cachedIndex = indexHtml()
        res.set('Cache-Control', 'no-cache').type('html').send(cachedIndex)
    }
    app.get('/', sendIndex)
    app.get('/index.html', sendIndex)
    app.use(express.static(config.publicDir, {
        index: false,
        setHeaders(res, file) {
            // Asset URLs carry ?v=<hash>, so they can be cached for long.
            res.set('Cache-Control', file.endsWith('.html') ? 'no-cache' : 'public, max-age=604800')
        },
    }))
    app.use('/mockups', express.static(path.join(config.root, 'mockups')))

    app.use((error, req, res, next) => {
        if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' })
        log.error('Unhandled error', { path: req.path, error: error.message })
        res.status(500).json({ error: 'Internal error.' })
    })

    startTokenKeepAlive({ store, api })
    startPushSubscriptions({ store, config, hub, api })
    return { app, store, hub, api, fixtures, forwarder }
}
