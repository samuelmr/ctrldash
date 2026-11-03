// Per-user integrations: secrets that widget tiles use but that never reach the browser or a
// shared dashboard (calendar ICS address, mail account, Spotify tokens).
import dns from 'node:dns/promises'
import net from 'node:net'
import express from 'express'
import { randomId, randomToken } from './crypto.js'
import { requireUser } from './auth.js'
import { log } from './log.js'

export const INTEGRATION_TYPES = ['calendar', 'mail', 'spotify']

export function publicIntegration(i) {
    return { id: i.id, type: i.type, name: i.name, public: i.public || {}, status: i.status || 'ok' }
}

// ---- SSRF protection for user-supplied hosts ----
function privateAddress(ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number)
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
    }
    const v = ip.toLowerCase()
    if (v.startsWith('::ffff:')) return privateAddress(v.slice(7))
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')
}

export async function assertPublicHost(hostname) {
    const host = String(hostname || '').replace(/^\[|\]$/g, '')
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
        throw Object.assign(new Error('That address is not allowed.'), { status: 400 })
    }
    const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true })
    if (!addresses.length || addresses.some((a) => privateAddress(a.address))) {
        throw Object.assign(new Error('That address is not allowed.'), { status: 400 })
    }
}

export function normaliseCalendarUrl(value) {
    const url = new URL(String(value || '').trim().replace(/^webcals?:\/\//i, 'https://'))
    if (url.protocol !== 'https:') throw Object.assign(new Error('Use an https:// (or webcal://) calendar address.'), { status: 400 })
    return url.toString()
}

function validate(type, body) {
    const name = String(body?.name || '').trim().slice(0, 60)
    if (type === 'calendar') {
        const url = normaliseCalendarUrl(body?.secret?.url)
        return { name: name || 'Calendar', public: { host: new URL(url).hostname }, secret: { url } }
    }
    if (type === 'mail') {
        const s = body?.secret || {}
        const host = String(s.host || '').trim()
        const user = String(s.user || '').trim()
        const port = Number(s.port) || 993
        if (!host || !user || ![993, 143].includes(port)) throw Object.assign(new Error('Mail needs host, user and port 993 or 143.'), { status: 400 })
        const secret = { host, port, user, password: String(s.password || ''), mailbox: String(s.mailbox || 'INBOX') }
        return { name: name || user, public: { host, user, mailbox: secret.mailbox }, secret }
    }
    throw Object.assign(new Error('This integration type is set up through its own sign-in.'), { status: 400 })
}

export function integrationsRouter({ store, cipher, config, spotify }) {
    const router = express.Router()
    const fail = (res, error) => res.status(error.status || 500).json({ error: error.message })

    router.get('/api/integrations', requireUser, (req, res) => {
        res.json({
            items: (req.user.integrations || []).map(publicIntegration),
            spotifyAvailable: spotify.configured,
        })
    })

    router.post('/api/integrations', requireUser, async (req, res) => {
        try {
            const type = String(req.body?.type || '')
            const clean = validate(type, req.body)
            if (type === 'calendar') await assertPublicHost(new URL(clean.secret.url).hostname)
            if (type === 'mail') await assertPublicHost(clean.secret.host)
            const integration = { id: randomId(), type, name: clean.name, public: clean.public, secret: cipher.encrypt(clean.secret), created: Date.now() }
            req.user.integrations = req.user.integrations || []
            if (req.user.integrations.length >= 50) throw Object.assign(new Error('Too many integrations.'), { status: 400 })
            req.user.integrations.push(integration)
            store.save()
            res.json(publicIntegration(integration))
        } catch (error) {
            fail(res, error)
        }
    })

    router.patch('/api/integrations/:id', requireUser, (req, res) => {
        const integration = (req.user.integrations || []).find((i) => i.id === req.params.id)
        if (!integration) return res.status(404).json({ error: 'No such integration.' })
        const name = String(req.body?.name || '').trim().slice(0, 60)
        if (name) integration.name = name
        if (integration.type === 'mail' && typeof req.body?.public?.openUrl === 'string') {
            integration.public.openUrl = req.body.public.openUrl.slice(0, 300)
        }
        store.save()
        res.json(publicIntegration(integration))
    })

    router.delete('/api/integrations/:id', requireUser, (req, res) => {
        req.user.integrations = (req.user.integrations || []).filter((i) => i.id !== req.params.id)
        store.save()
        res.json({ ok: true })
    })

    // ---- Spotify sign-in ----
    const pending = new Map()
    router.get('/auth/spotify/start', (req, res) => {
        if (!req.user) return res.redirect('/#/login')
        if (!spotify.configured) return res.redirect('/#/settings?error=' + encodeURIComponent('Spotify is not configured on this server.'))
        const state = randomToken(16)
        pending.set(state, { userId: req.user.id, created: Date.now() })
        res.redirect(spotify.authorizeUrl(state))
    })

    router.get('/auth/spotify/callback', async (req, res) => {
        const back = (params) => res.redirect('/#/settings?' + new URLSearchParams(params))
        const p = pending.get(String(req.query.state || ''))
        pending.delete(String(req.query.state || ''))
        const user = p && Date.now() - p.created < 15 * 60e3 && store.user(p.userId)
        if (!user) return back({ error: 'The Spotify sign-in expired. Try again.' })
        if (!req.query.code) return back({ error: `Spotify: ${req.query.error || 'no code'}` })
        try {
            const tokens = await spotify.exchangeCode(String(req.query.code))
            const integration = { id: randomId(), type: 'spotify', name: 'Spotify', public: {}, created: Date.now() }
            spotify.applyTokens(integration, tokens)
            const me = await spotify.call(integration, 'GET', '/me').catch(() => null)
            integration.public = { displayName: me?.display_name || me?.id || '', product: me?.product || '' }
            integration.name = `Spotify${integration.public.displayName ? ' – ' + integration.public.displayName : ''}`
            user.integrations = (user.integrations || []).filter((i) => i.type !== 'spotify')
            user.integrations.push(integration)
            store.save()
            back({ connected: 'Spotify' })
        } catch (error) {
            log.error('Spotify connect failed', { error: error.message })
            back({ error: error.message })
        }
    })

    return router
}
