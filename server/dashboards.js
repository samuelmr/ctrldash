// Dashboard storage and copy-on-share. Dashboards belong to one user. Sharing gives out a
// link; opening it shows a preview and "Add a copy", which copies the dashboard (and the
// dashboards it links to) into the recipient's account.
import express from 'express'
import { randomToken } from './crypto.js'
import { requireUser } from './auth.js'

export const TILE_TYPES = ['device', 'link', 'clock', 'weather', 'calendar', 'mail', 'spotify', 'scene', 'mode', 'weblink', 'text']
const ID = /^[\w-]{1,64}$/
const MAX_JSON = 300000

const bad = (message) => Object.assign(new Error(message), { status: 400 })
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi

export function cleanDashboard(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Dashboard must be an object.')
    if (JSON.stringify(input).length > MAX_JSON) throw bad('Dashboard is too large.')
    if (!ID.test(input.id || '')) throw bad('Invalid dashboard id.')
    const name = String(input.name || '').trim().slice(0, 60)
    if (!name) throw bad('Dashboard needs a name.')
    if (!int(input.columns, 2, 16)) throw bad('Columns must be 2–16.')
    if (!Array.isArray(input.tiles) || input.tiles.length > 300) throw bad('Too many tiles.')
    const ids = new Set()
    const tiles = input.tiles.map((t) => {
        if (!t || typeof t !== 'object' || !ID.test(t.id || '') || ids.has(t.id)) throw bad('Invalid tile id.')
        ids.add(t.id)
        if (!TILE_TYPES.includes(t.type)) throw bad(`Unknown tile type ${t.type}.`)
        if (!int(t.x, 0, 15) || !int(t.y, 0, 500) || !int(t.w, 1, 16) || !int(t.h, 1, 12)) throw bad('Invalid tile position.')
        return t
    })
    return {
        id: input.id,
        name,
        icon: String(input.icon || 'grid_view').slice(0, 40),
        columns: input.columns,
        fit: Boolean(input.fit),
        theme: ['auto', 'light', 'dark'].includes(input.theme) ? input.theme : undefined,
        tiles,
        updated: Date.now(),
    }
}

// Removes references to the owner's private integrations (calendar URLs, mail accounts…).
function stripPrivate(tile) {
    const copy = structuredClone(tile)
    delete copy.integrationId
    return copy
}

// The shared dashboard plus every dashboard reachable from it through link tiles.
function linkedClosure(user, rootId) {
    const byId = new Map(user.dashboards.map((d) => [d.id, d]))
    const out = []
    const queue = [rootId]
    const seen = new Set()
    while (queue.length) {
        const id = queue.shift()
        if (seen.has(id) || !byId.has(id)) continue
        seen.add(id)
        const d = byId.get(id)
        out.push(d)
        for (const t of d.tiles) if (t.type === 'link' && t.target) queue.push(t.target)
    }
    return out
}

function uniqueId(existing, base) {
    let id = (base || 'dashboard').slice(0, 50)
    let n = 2
    while (existing.has(id)) id = `${base.slice(0, 50)}-${n++}`
    existing.add(id)
    return id
}

export function copyDashboards(sourceUser, rootId, targetUser, { includeLinked }) {
    const sources = includeLinked ? linkedClosure(sourceUser, rootId) : sourceUser.dashboards.filter((d) => d.id === rootId)
    const existing = new Set(targetUser.dashboards.map((d) => d.id))
    const idMap = new Map(sources.map((d) => [d.id, uniqueId(existing, d.id)]))
    const copies = sources.map((d) => ({
        ...structuredClone(d),
        id: idMap.get(d.id),
        tiles: d.tiles.map((t) => {
            const tile = stripPrivate(t)
            if (tile.type === 'link' && idMap.has(tile.target)) tile.target = idMap.get(tile.target)
            return tile
        }),
        copiedFrom: sourceUser.username,
        updated: Date.now(),
    }))
    targetUser.dashboards.push(...copies)
    return copies
}

export function dashboardsRouter({ store }) {
    const router = express.Router()
    const fail = (res, error) => res.status(error.status || 500).json({ error: error.message })

    router.get('/api/dashboards', requireUser, (req, res) => {
        res.json(req.user.dashboards)
    })

    router.put('/api/dashboards/:id', requireUser, (req, res) => {
        try {
            const dashboard = cleanDashboard({ ...req.body, id: req.params.id })
            const list = req.user.dashboards
            const i = list.findIndex((d) => d.id === dashboard.id)
            if (i >= 0) list[i] = { ...dashboard, copiedFrom: list[i].copiedFrom }
            else {
                if (list.length >= 200) throw bad('Too many dashboards.')
                list.push(dashboard)
            }
            store.save()
            res.json(dashboard)
        } catch (error) {
            fail(res, error)
        }
    })

    router.delete('/api/dashboards/:id', requireUser, (req, res) => {
        req.user.dashboards = req.user.dashboards.filter((d) => d.id !== req.params.id)
        for (const [token, share] of Object.entries(store.data.shares)) {
            if (share.userId === req.user.id && share.dashboardId === req.params.id) delete store.data.shares[token]
        }
        store.save()
        res.json({ ok: true })
    })

    router.post('/api/dashboards/order', requireUser, (req, res) => {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids : []
        const rank = new Map(ids.map((id, i) => [id, i]))
        req.user.dashboards.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9))
        store.save()
        res.json({ ok: true })
    })

    // ---- sharing ----
    const shareOf = (user, dashboardId) =>
        Object.entries(store.data.shares).find(([, s]) => s.userId === user.id && s.dashboardId === dashboardId)

    router.get('/api/dashboards/:id/share', requireUser, (req, res) => {
        const found = shareOf(req.user, req.params.id)
        res.json({ token: found ? found[0] : null })
    })

    router.post('/api/dashboards/:id/share', requireUser, (req, res) => {
        if (!req.user.dashboards.some((d) => d.id === req.params.id)) return res.status(404).json({ error: 'No such dashboard.' })
        const found = shareOf(req.user, req.params.id)
        const token = found ? found[0] : randomToken(12)
        if (!found) {
            store.data.shares[token] = { userId: req.user.id, dashboardId: req.params.id, created: Date.now() }
            store.save()
        }
        res.json({ token })
    })

    router.delete('/api/dashboards/:id/share', requireUser, (req, res) => {
        const found = shareOf(req.user, req.params.id)
        if (found) {
            delete store.data.shares[found[0]]
            store.save()
        }
        res.json({ ok: true })
    })

    function resolveShare(token) {
        const share = store.data.shares[token]
        const owner = share && store.user(share.userId)
        const dashboard = owner && owner.dashboards.find((d) => d.id === share.dashboardId)
        if (!dashboard) throw Object.assign(new Error('This share link is no longer valid.'), { status: 404 })
        return { owner, dashboard }
    }

    router.get('/api/shares/:token', requireUser, (req, res) => {
        try {
            const { owner, dashboard } = resolveShare(req.params.token)
            const linked = linkedClosure(owner, dashboard.id).length - 1
            res.json({
                from: owner.username,
                linked,
                dashboard: { ...dashboard, tiles: dashboard.tiles.map(stripPrivate) },
            })
        } catch (error) {
            fail(res, error)
        }
    })

    router.post('/api/shares/:token/copy', requireUser, (req, res) => {
        try {
            const { owner, dashboard } = resolveShare(req.params.token)
            const copies = copyDashboards(owner, dashboard.id, req.user, { includeLinked: Boolean(req.body?.includeLinked) })
            store.save()
            res.json({ id: copies[0].id, count: copies.length })
        } catch (error) {
            fail(res, error)
        }
    })

    return router
}
