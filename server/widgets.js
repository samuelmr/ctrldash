// Data for non-SmartThings tiles: weather, calendar, unread mail and Spotify.
// Responses are cached briefly so many wall tablets don't multiply upstream requests.
import express from 'express'
import ical from 'node-ical'
import { ImapFlow } from 'imapflow'
import { requireUser } from './auth.js'
import { assertPublicHost } from './integrations.js'
import { log } from './log.js'

class Cache {
    constructor() {
        this.map = new Map()
    }
    async get(key, ttlMs, load) {
        const hit = this.map.get(key)
        if (hit && Date.now() - hit.at < ttlMs) return hit.value
        if (hit && hit.loading) return hit.loading
        const loading = load().then((value) => {
            this.map.set(key, { at: Date.now(), value })
            return value
        }, (error) => {
            this.map.delete(key)
            throw error
        })
        this.map.set(key, { ...(hit || { at: 0 }), loading })
        if (this.map.size > 500) this.map.delete(this.map.keys().next().value)
        return loading
    }
}

// ---- weather (Open-Meteo, no API key) ----
export async function fetchWeather(lat, lon, fetchImpl = fetch) {
    const params = new URLSearchParams({
        latitude: lat, longitude: lon, timezone: 'auto', forecast_days: '7', wind_speed_unit: 'ms',
        current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day,precipitation',
        hourly: 'temperature_2m,weather_code,precipitation_probability,is_day',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset',
    })
    const response = await fetchImpl(`https://api.open-meteo.com/v1/forecast?${params}`)
    if (!response.ok) throw new Error(`Weather service returned ${response.status}`)
    const d = await response.json()
    const nowLocal = d.current.time // local time string, e.g. "2026-10-31T00:15"
    const start = Math.max(0, d.hourly.time.findIndex((t) => t > nowLocal) - 1)
    return {
        timezone: d.timezone,
        current: {
            time: d.current.time,
            temperature: d.current.temperature_2m,
            feelsLike: d.current.apparent_temperature,
            code: d.current.weather_code,
            wind: d.current.wind_speed_10m,
            isDay: d.current.is_day === 1,
            precipitation: d.current.precipitation,
        },
        hourly: d.hourly.time.slice(start + 1, start + 25).map((time, i) => ({
            time,
            temperature: d.hourly.temperature_2m[start + 1 + i],
            code: d.hourly.weather_code[start + 1 + i],
            precipProbability: d.hourly.precipitation_probability[start + 1 + i],
            isDay: d.hourly.is_day[start + 1 + i] === 1,
        })),
        daily: d.daily.time.map((date, i) => ({
            date,
            max: d.daily.temperature_2m_max[i],
            min: d.daily.temperature_2m_min[i],
            code: d.daily.weather_code[i],
            precipitation: d.daily.precipitation_sum[i],
            sunrise: d.daily.sunrise[i],
            sunset: d.daily.sunset[i],
        })),
    }
}

// ---- calendar (ICS address) ----
export function upcomingEvents(icsText, { from = new Date(), days = 14, max = 8 } = {}) {
    const to = new Date(from.getTime() + days * 86400e3)
    const data = ical.sync.parseICS(icsText)
    const events = []
    const push = (ev, start, end) => {
        const allDay = ev.datetype === 'date' || start.dateOnly === true
        if (end <= from || start >= to) return
        events.push({
            title: String(ev.summary?.val ?? ev.summary ?? '(no title)'),
            location: ev.location ? String(ev.location?.val ?? ev.location) : '',
            start: start.toISOString(),
            end: end.toISOString(),
            allDay,
        })
    }
    for (const ev of Object.values(data)) {
        if (!ev || ev.type !== 'VEVENT' || !ev.start) continue
        if (ev.status === 'CANCELLED') continue
        const duration = (ev.end ? new Date(ev.end) : new Date(ev.start)) - new Date(ev.start)
        if (!ev.rrule) {
            push(ev, new Date(ev.start), new Date(new Date(ev.start).getTime() + duration))
            continue
        }
        const lookBack = new Date(from.getTime() - Math.max(duration, 0))
        for (const date of ev.rrule.between(lookBack, to, true)) {
            const key = date.toISOString().slice(0, 10)
            if (ev.exdate && Object.keys(ev.exdate).some((k) => k.slice(0, 10) === key)) continue
            const override = ev.recurrences && Object.entries(ev.recurrences).find(([k]) => k.slice(0, 10) === key)
            if (override) {
                const o = override[1]
                if (o.status === 'CANCELLED') continue
                push(o, new Date(o.start), new Date(o.end || o.start))
            } else {
                push(ev, date, new Date(date.getTime() + duration))
            }
        }
    }
    events.sort((a, b) => a.start.localeCompare(b.start))
    return events.slice(0, max)
}

async function fetchIcs(url, fetchImpl = fetch) {
    await assertPublicHost(new URL(url).hostname)
    const response = await fetchImpl(url, { redirect: 'error', headers: { Accept: 'text/calendar' } })
    if (!response.ok) throw new Error(`Calendar returned ${response.status}`)
    const text = await response.text()
    if (text.length > 10e6) throw new Error('Calendar is too large.')
    return text
}

// ---- unread mail (IMAP) ----
async function unreadCount(secret) {
    await assertPublicHost(secret.host)
    const client = new ImapFlow({
        host: secret.host, port: secret.port, secure: secret.port === 993,
        auth: { user: secret.user, pass: secret.password }, logger: false,
        socketTimeout: 20000, greetingTimeout: 10000,
    })
    await client.connect()
    try {
        const status = await client.status(secret.mailbox || 'INBOX', { unseen: true, messages: true })
        return { unread: status.unseen, total: status.messages }
    } finally {
        await client.logout().catch(() => {})
    }
}

// ---- Spotify Web API ----
export class Spotify {
    constructor({ config, store, cipher, fetchImpl = fetch }) {
        this.cfg = config.spotify
        this.store = store
        this.cipher = cipher
        this.fetch = fetchImpl
    }
    get configured() {
        return Boolean(this.cfg.clientId && this.cfg.clientSecret)
    }
    authorizeUrl(state) {
        return 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
            client_id: this.cfg.clientId, response_type: 'code', redirect_uri: this.cfg.redirectUri, state,
            scope: 'user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private',
        })
    }
    async token(params) {
        const response = await this.fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Authorization: 'Basic ' + Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString('base64'),
            },
            body: new URLSearchParams(params),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw Object.assign(new Error(`Spotify sign-in failed: ${body.error_description || body.error || response.status}`), { status: response.status })
        return body
    }
    exchangeCode(code) {
        return this.token({ grant_type: 'authorization_code', code, redirect_uri: this.cfg.redirectUri })
    }
    applyTokens(integration, tokens) {
        const old = integration.secret ? this.cipher.decrypt(integration.secret) : {}
        integration.secret = this.cipher.encrypt({
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token || old.refreshToken,
        })
        integration.expiresAt = Date.now() + (tokens.expires_in || 3600) * 1000
        integration.status = 'ok'
        this.store.save()
    }
    async call(integration, method, path, body) {
        if (Date.now() > (integration.expiresAt || 0) - 60e3) {
            const { refreshToken } = this.cipher.decrypt(integration.secret)
            this.applyTokens(integration, await this.token({ grant_type: 'refresh_token', refresh_token: refreshToken }))
        }
        const { accessToken } = this.cipher.decrypt(integration.secret)
        const response = await this.fetch('https://api.spotify.com/v1' + path, {
            method,
            headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        })
        if (response.status === 204) return null
        const data = await response.json().catch(() => null)
        if (!response.ok) {
            throw Object.assign(new Error(data?.error?.message || `Spotify returned ${response.status}`), { status: response.status === 404 ? 409 : 502 })
        }
        return data
    }
}

export function widgetsRouter({ cipher, spotify, fetchImpl = fetch }) {
    const router = express.Router()
    const cache = new Cache()
    const fail = (res, error) => res.status(error.status && error.status < 500 ? error.status : 502).json({ error: error.message })
    const integrationOf = (req, type) => {
        const i = (req.user.integrations || []).find((x) => x.id === req.params.id && x.type === type)
        if (!i) throw Object.assign(new Error('This tile needs an integration. Edit the tile to choose one.'), { status: 404, code: 'no-integration' })
        return i
    }

    router.get('/api/widgets/weather', requireUser, async (req, res) => {
        const lat = Number(req.query.lat)
        const lon = Number(req.query.lon)
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
            return res.status(400).json({ error: 'Weather needs a location.' })
        }
        try {
            const key = `${lat.toFixed(2)},${lon.toFixed(2)}`
            res.json(await cache.get(`w:${key}`, 10 * 60e3, () => fetchWeather(lat.toFixed(3), lon.toFixed(3), fetchImpl)))
        } catch (error) {
            log.warn('Weather failed', { error: error.message })
            fail(res, error)
        }
    })

    router.get('/api/widgets/calendar/:id', requireUser, async (req, res) => {
        try {
            const integration = integrationOf(req, 'calendar')
            const { url } = cipher.decrypt(integration.secret)
            const text = await cache.get(`c:${integration.id}`, 5 * 60e3, () => fetchIcs(url, fetchImpl))
            const days = Math.min(Number(req.query.days) || 14, 60)
            const max = Math.min(Number(req.query.max) || 8, 30)
            res.json({ events: upcomingEvents(text, { days, max }) })
        } catch (error) {
            log.warn('Calendar failed', { error: error.message })
            fail(res, error)
        }
    })

    router.get('/api/widgets/mail/:id', requireUser, async (req, res) => {
        try {
            const integration = integrationOf(req, 'mail')
            const secret = cipher.decrypt(integration.secret)
            const result = await cache.get(`m:${integration.id}`, 60e3, () => unreadCount(secret))
            res.json({ ...result, mailbox: secret.mailbox, openUrl: integration.public.openUrl || '' })
        } catch (error) {
            log.warn('Mail failed', { error: error.message })
            fail(res, error)
        }
    })

    router.get('/api/widgets/spotify/:id/state', requireUser, async (req, res) => {
        try {
            const integration = integrationOf(req, 'spotify')
            const player = await spotify.call(integration, 'GET', '/me/player')
            const item = player?.item
            res.json({
                active: Boolean(player),
                playing: Boolean(player?.is_playing),
                device: player?.device ? { id: player.device.id, name: player.device.name, volume: player.device.volume_percent } : null,
                track: item ? {
                    name: item.name,
                    artist: (item.artists || item.show && [item.show] || []).map((a) => a.name).join(', '),
                    image: (item.album?.images || item.images || []).slice(-2)[0]?.url || null,
                    uri: item.uri,
                } : null,
            })
        } catch (error) {
            fail(res, error)
        }
    })

    router.get('/api/widgets/spotify/:id/devices', requireUser, async (req, res) => {
        try {
            const integration = integrationOf(req, 'spotify')
            const data = await spotify.call(integration, 'GET', '/me/player/devices')
            res.json((data?.devices || []).map((d) => ({ id: d.id, name: d.name, type: d.type, active: d.is_active })))
        } catch (error) {
            fail(res, error)
        }
    })

    router.post('/api/widgets/spotify/:id/command', requireUser, async (req, res) => {
        try {
            const integration = integrationOf(req, 'spotify')
            const action = String(req.body?.action || '')
            const device = req.body?.deviceId ? `?device_id=${encodeURIComponent(req.body.deviceId)}` : ''
            const uri = String(req.body?.uri || '')
            if (action === 'play') {
                const body = /^spotify:(track):/.test(uri) ? { uris: [uri] } : uri ? { context_uri: uri } : undefined
                await spotify.call(integration, 'PUT', `/me/player/play${device}`, body)
            } else if (action === 'pause') await spotify.call(integration, 'PUT', `/me/player/pause${device}`)
            else if (action === 'next') await spotify.call(integration, 'POST', `/me/player/next${device}`)
            else if (action === 'previous') await spotify.call(integration, 'POST', `/me/player/previous${device}`)
            else return res.status(400).json({ error: 'Unknown action.' })
            res.json({ ok: true })
        } catch (error) {
            fail(res, error.status === 409 ? Object.assign(error, { message: 'No active Spotify device. Open Spotify on a speaker or phone first.' }) : error)
        }
    })

    return router
}
