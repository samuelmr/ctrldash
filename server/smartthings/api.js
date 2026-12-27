// SmartThings REST API provider for OAuth connections (API_ONLY app).
// Access tokens live 24 h and refresh tokens 30 days; refresh tokens rotate on use, so
// refreshes are serialised per connection.
import { log } from '../log.js'

// Retry-After in seconds (SmartThings may send seconds or a date), or null.
function retryAfterSeconds(response) {
    const value = response.headers?.get?.('retry-after')
    if (!value) return null
    const seconds = Number(value)
    return (Number.isNaN(seconds) ? Math.ceil((Date.parse(value) - Date.now()) / 1000) : seconds) || null
}

export class SmartThingsApi {
    constructor({ config, store, cipher, fetchImpl = globalThis.fetch }) {
        this.cfg = config.smartthings
        this.store = store
        this.cipher = cipher
        this.fetch = fetchImpl
        this.refreshing = new Map()
    }

    get configured() {
        return Boolean(this.cfg.clientId && this.cfg.clientSecret)
    }

    authorizeUrl(state) {
        const params = new URLSearchParams({
            client_id: this.cfg.clientId,
            response_type: 'code',
            redirect_uri: this.cfg.redirectUri,
            scope: this.cfg.scope,
            state,
        })
        return `${this.cfg.authorizeUrl}?${params}`
    }

    async tokenRequest(params) {
        const response = await this.fetch(this.cfg.tokenUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Authorization: 'Basic ' + Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString('base64'),
            },
            body: new URLSearchParams({ client_id: this.cfg.clientId, ...params }),
        })
        const text = await response.text()
        let body
        try {
            body = JSON.parse(text)
        } catch {
            body = { error: text.slice(0, 200) }
        }
        if (!response.ok || !body.access_token) {
            const error = new Error(`SmartThings token request failed (${response.status}): ${body.error_description || body.error || 'no token'}`)
            error.status = response.status
            error.retryAfter = retryAfterSeconds(response)
            throw error
        }
        return body
    }

    exchangeCode(code) {
        return this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.cfg.redirectUri })
    }

    // Stores a token response on a connection (secrets encrypted).
    applyTokens(conn, tokens) {
        conn.secret = this.cipher.encrypt({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token })
        conn.expiresAt = Date.now() + (Number(tokens.expires_in) || 86400) * 1000
        conn.refreshedAt = Date.now()
        conn.status = 'ok'
        if (tokens.installed_app_id) conn.installedAppId = tokens.installed_app_id
        this.store.save()
    }

    async refresh(conn) {
        if (this.refreshing.has(conn.id)) return this.refreshing.get(conn.id)
        const job = (async () => {
            const { refreshToken } = this.cipher.decrypt(conn.secret)
            try {
                const tokens = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken })
                this.applyTokens(conn, tokens)
                log.info('SmartThings token refreshed', { connection: conn.id, locations: (conn.locations || []).map((l) => l.locationId) })
            } catch (error) {
                if (error.status === 400 || error.status === 401) {
                    conn.status = 'expired'
                    this.store.save()
                }
                throw error
            }
        })().finally(() => this.refreshing.delete(conn.id))
        this.refreshing.set(conn.id, job)
        return job
    }

    async request(conn, method, path, body, retried = false) {
        if (conn.status === 'expired') throw Object.assign(new Error('SmartThings connection expired; reconnect the location.'), { code: 'reconnect' })
        if (!conn.expiresAt || conn.expiresAt - Date.now() < 10 * 60e3) await this.refresh(conn)
        const { accessToken } = this.cipher.decrypt(conn.secret)
        const url = path.startsWith('http') ? path : this.cfg.apiUrl + path
        const response = await this.fetch(url, {
            method,
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        })
        if (response.status === 401 && !retried) {
            await this.refresh(conn)
            return this.request(conn, method, path, body, true)
        }
        const text = await response.text()
        let data = {}
        try {
            if (text) data = JSON.parse(text)
        } catch (error) {
            if (response.ok) throw error // an error answer may be plain text; its status matters
        }
        if (!response.ok) {
            const message = data?.error?.message || data?.message || response.statusText || text.slice(0, 200)
            throw Object.assign(new Error(`SmartThings ${method} ${path} failed (${response.status}): ${message}`), { status: response.status, retryAfter: retryAfterSeconds(response) })
        }
        return data
    }

    async list(conn, path) {
        const items = []
        let next = path
        while (next) {
            const page = await this.request(conn, 'GET', next)
            items.push(...(page.items || []))
            next = page._links?.next?.href || null
        }
        return items
    }

    devices(conn, locationId) {
        return this.list(conn, `/devices?locationId=${locationId}&includeStatus=true&includeHealth=true`)
    }
    deviceStatus(conn, deviceId) {
        return this.request(conn, 'GET', `/devices/${deviceId}/status`)
    }
    deviceHealth(conn, deviceId) {
        return this.request(conn, 'GET', `/devices/${deviceId}/health`)
    }
    command(conn, deviceId, commands) {
        return this.request(conn, 'POST', `/devices/${deviceId}/commands`, { commands })
    }
    location(conn, locationId) {
        return this.request(conn, 'GET', `/locations/${locationId}`)
    }
    locations(conn) {
        return this.list(conn, '/locations')
    }
    installedApp(conn, installedAppId) {
        return this.request(conn, 'GET', `/installedapps/${installedAppId}`)
    }
    rooms(conn, locationId) {
        return this.list(conn, `/locations/${locationId}/rooms`)
    }
    scenes(conn, locationId) {
        return this.list(conn, `/scenes?locationId=${locationId}`)
    }
    executeScene(conn, sceneId) {
        return this.request(conn, 'POST', `/scenes/${sceneId}/execute`)
    }
    modes(conn, locationId) {
        return this.list(conn, `/locations/${locationId}/modes`)
    }
    currentMode(conn, locationId) {
        return this.request(conn, 'GET', `/locations/${locationId}/modes/current`)
    }
    setMode(conn, locationId, modeId) {
        return this.request(conn, 'PUT', `/locations/${locationId}/modes/current`, { modeId })
    }

    // ---- event subscriptions (per installed app; events go to the app's target URL) ----
    deleteSubscriptions(conn) {
        return this.request(conn, 'DELETE', `/installedapps/${conn.installedAppId}/subscriptions`)
    }
    createSubscription(conn, body) {
        return this.request(conn, 'POST', `/installedapps/${conn.installedAppId}/subscriptions`, body)
    }
}
