// Runtime configuration from environment variables (see .env.example).
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = process.env

// TRUST_PROXY: which proxies may set X-Forwarded-For (Express 'trust proxy'): true/false,
// a hop count, or an IP, subnet, 'loopback' or comma-separated list.
function parseTrustProxy(value) {
    if (value === 'true') return true
    if (value === 'false') return false
    if (/^\d+$/.test(value)) return Number(value)
    return value
}

export function loadConfig(overrides = {}) {
    const publicUrl = (env.PUBLIC_URL || `http://localhost:${env.PORT || 6872}`).replace(/\/$/, '')
    const config = {
        root,
        port: Number(env.PORT) || 6872,
        publicUrl,
        secureCookies: publicUrl.startsWith('https:'),
        dataDir: path.resolve(root, env.DATA_DIR || 'data'),
        publicDir: path.join(root, 'public'),
        // Encrypts tokens and integration secrets at rest. Required in production.
        secretKey: env.SECRET_KEY || '',
        trustProxy: parseTrustProxy((env.TRUST_PROXY || 'loopback').trim()),
        allowSignup: env.ALLOW_SIGNUP !== 'false',
        smartthings: {
            clientId: env.ST_CLIENT_ID || '',
            clientSecret: env.ST_CLIENT_SECRET || '',
            authorizeUrl: env.ST_AUTHORIZE_URL || 'https://api.smartthings.com/oauth/authorize',
            tokenUrl: env.ST_TOKEN_URL || 'https://api.smartthings.com/oauth/token',
            apiUrl: env.ST_API_URL || 'https://api.smartthings.com/v1',
            scope: env.ST_SCOPE || 'r:locations:* x:locations:* r:devices:* x:devices:* r:scenes:* x:scenes:*',
            redirectUri: `${publicUrl}/auth/smartthings/callback`,
            // Device events are pushed to this URL (the app's apiOnly.targetUrl). SmartThings only
            // delivers to https, so push is off for plain-http installs unless ST_PUSH=true.
            eventsUrl: `${publicUrl}/smartthings/events`,
            push: env.ST_PUSH ? env.ST_PUSH === 'true' : publicUrl.startsWith('https:'),
            // Certificates for the HTTP signatures on pushed events: <keyUrl><keyId>.
            keyUrl: env.ST_KEY_URL || 'https://key.smartthings.com',
        },
        // Fixture locations replace SmartThings for development and demos.
        // FIXTURES_DIR holds <name>/devices.json, rooms.json, location.json, scenes.json.
        fixturesDir: env.FIXTURES_DIR ? path.resolve(root, env.FIXTURES_DIR) : path.join(root, 'fixtures'),
        fixtures: (env.FIXTURES || 'demo').split(',').map((s) => s.trim()).filter(Boolean),
        spotify: {
            clientId: env.SPOTIFY_CLIENT_ID || '',
            clientSecret: env.SPOTIFY_CLIENT_SECRET || '',
            redirectUri: `${publicUrl}/auth/spotify/callback`,
        },
        // Pushed events of these locations are passed on to FORWARD_URL (server/forward.js).
        forward: {
            url: env.FORWARD_URL || '',
            token: env.FORWARD_TOKEN || '',
            locations: (env.FORWARD_LOCATIONS || '').split(',').map((s) => s.trim()).filter(Boolean),
        },
        pollIntervalMs: Number(env.POLL_INTERVAL_MS) || 10000,
        // Poll interval for a location whose device events are pushed (a periodic resync).
        pushResyncMs: Number(env.PUSH_RESYNC_MS) || 60000,
        idleAfterMs: Number(env.IDLE_AFTER_MS) || 120000,
        longPollMs: Number(env.LONG_POLL_MS) || 25000,
        ...overrides,
    }
    return config
}
