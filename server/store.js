// A single JSON document on disk, written atomically (tmp file + rename) and debounced.
// The data set is small (users, their dashboards and connections), so this beats a database
// for transparency and zero native dependencies.
import fs from 'node:fs'
import path from 'node:path'
import { log } from './log.js'

const EMPTY = () => ({ version: 1, users: {}, sessions: {}, shares: {} })

export class Store {
    constructor(file) {
        this.file = file
        this.timer = null
        this.data = EMPTY()
        if (fs.existsSync(file)) {
            this.data = Object.assign(EMPTY(), JSON.parse(fs.readFileSync(file, 'utf8')))
        }
    }

    static open(dir) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        return new Store(path.join(dir, 'db.json'))
    }

    save() {
        if (this.timer) return
        this.timer = setTimeout(() => this.flush(), 200)
    }

    flush() {
        clearTimeout(this.timer)
        this.timer = null
        const tmp = this.file + '.tmp'
        try {
            fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 })
            fs.renameSync(tmp, this.file)
        } catch (error) {
            log.error('Saving the store failed', { error: error.message })
        }
    }

    // ---- users ----
    user(id) {
        return this.data.users[id] || null
    }

    userByName(username) {
        const name = String(username || '').toLowerCase()
        return Object.values(this.data.users).find((u) => u.username.toLowerCase() === name) || null
    }

    allUsers() {
        return Object.values(this.data.users)
    }

    addUser(user) {
        this.data.users[user.id] = Object.assign({ dashboards: [], connections: [], integrations: [], settings: {} }, user)
        this.save()
        return this.data.users[user.id]
    }
}
