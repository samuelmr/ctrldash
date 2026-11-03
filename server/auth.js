// Local accounts (username + password) with long-lived cookie sessions.
import express from 'express'
import { hashPassword, randomId, randomToken, sha256, verifyPassword } from './crypto.js'
import { log } from './log.js'

const COOKIE = 'cd_sid'
const SESSION_DAYS = 400 // wall-mounted iPads should stay signed in
const USERNAME = /^[\p{L}\p{N}._@-]{3,40}$/u

export function parseCookies(header) {
    const out = {}
    for (const part of String(header || '').split(';')) {
        const i = part.indexOf('=')
        if (i < 0) continue
        const name = part.slice(0, i).trim()
        try {
            out[name] = decodeURIComponent(part.slice(i + 1).trim())
        } catch {
            out[name] = part.slice(i + 1).trim()
        }
    }
    return out
}

function cookieHeader(config, value, maxAgeSeconds) {
    return [
        `${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`,
        config.secureCookies ? 'Secure' : null,
    ].filter(Boolean).join('; ')
}

export function createSession(store, config, res, user, req) {
    const token = randomToken()
    store.data.sessions[sha256(token)] = {
        userId: user.id,
        created: Date.now(),
        lastSeen: Date.now(),
        agent: String(req.get('user-agent') || '').slice(0, 200),
    }
    store.save()
    res.set('Set-Cookie', cookieHeader(config, token, SESSION_DAYS * 86400))
}

// Attaches req.user (or null) from the session cookie.
export function sessionMiddleware(store) {
    return (req, res, next) => {
        req.user = null
        const token = parseCookies(req.headers.cookie)[COOKIE]
        if (token) {
            const key = sha256(token)
            const session = store.data.sessions[key]
            if (session && store.user(session.userId)) {
                req.user = store.user(session.userId)
                req.sessionKey = key
                if (Date.now() - session.lastSeen > 3600e3) {
                    session.lastSeen = Date.now()
                    store.save()
                }
            }
        }
        next()
    }
}

export function requireUser(req, res, next) {
    if (!req.user) return res.status(401).json({ error: 'Sign in first.' })
    next()
}

// Mutating API calls must carry a custom header. Browsers can't add one cross-site without a
// CORS preflight (which we never approve), so this blocks CSRF even on iOS 9, where
// SameSite cookies aren't supported.
export function csrfGuard(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD') return next()
    if (req.get('x-ctrldash') !== '1') return res.status(403).json({ error: 'Missing request header.' })
    next()
}

// Brute-force protection: at most 10 failed logins per username+IP per 15 minutes.
const failures = new Map()
function tooManyFailures(key) {
    const now = Date.now()
    const list = (failures.get(key) || []).filter((t) => now - t < 15 * 60e3)
    failures.set(key, list)
    return list.length >= 10
}

export function authRouter({ store, config }) {
    const router = express.Router()

    router.post('/api/signup', (req, res) => {
        if (!config.allowSignup) return res.status(403).json({ error: 'Sign-up is closed on this server.' })
        const username = String(req.body?.username || '').trim()
        const password = String(req.body?.password || '')
        if (!USERNAME.test(username)) {
            return res.status(400).json({ error: 'Username: 3–40 letters, digits or . _ @ -' })
        }
        if (password.length < 8) return res.status(400).json({ error: 'Password: at least 8 characters.' })
        if (store.userByName(username)) return res.status(409).json({ error: 'That username is taken.' })
        const user = store.addUser({ id: randomId(), username, passwordHash: hashPassword(password), created: Date.now() })
        log.info('User signed up', { userId: user.id })
        createSession(store, config, res, user, req)
        res.json({ ok: true })
    })

    router.post('/api/login', (req, res) => {
        const username = String(req.body?.username || '').trim()
        const password = String(req.body?.password || '')
        const key = `${username.toLowerCase()}|${req.ip}`
        if (tooManyFailures(key)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' })
        const user = store.userByName(username)
        if (!user || !verifyPassword(password, user.passwordHash)) {
            failures.get(key).push(Date.now())
            return res.status(401).json({ error: 'Wrong username or password.' })
        }
        failures.delete(key)
        createSession(store, config, res, user, req)
        res.json({ ok: true })
    })

    router.post('/api/logout', (req, res) => {
        if (req.sessionKey) {
            delete store.data.sessions[req.sessionKey]
            store.save()
        }
        res.set('Set-Cookie', cookieHeader(config, '', 0))
        res.json({ ok: true })
    })

    router.post('/api/password', (req, res) => {
        if (!req.user) return res.status(401).json({ error: 'Sign in first.' })
        const current = String(req.body?.current || '')
        const next = String(req.body?.password || '')
        if (!verifyPassword(current, req.user.passwordHash)) return res.status(400).json({ error: 'Current password is wrong.' })
        if (next.length < 8) return res.status(400).json({ error: 'Password: at least 8 characters.' })
        req.user.passwordHash = hashPassword(next)
        // Sign out every other session.
        for (const [key, session] of Object.entries(store.data.sessions)) {
            if (session.userId === req.user.id && key !== req.sessionKey) delete store.data.sessions[key]
        }
        store.save()
        res.json({ ok: true })
    })

    return router
}
