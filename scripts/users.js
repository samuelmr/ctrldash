// User administration for the JSON store. Stop the server first (pm2 stop), because the
// running server keeps the store in memory and would overwrite changes.
//   node scripts/users.js list
//   node scripts/users.js delete <username>
//   node scripts/users.js password <username> <new password>
import path from 'node:path'
import { loadConfig } from '../server/config.js'
import { hashPassword } from '../server/crypto.js'
import { Store } from '../server/store.js'

const [command, name, value] = process.argv.slice(2)
const config = loadConfig()
const store = new Store(path.join(config.dataDir, 'db.json'))

if (command === 'list') {
    for (const u of store.allUsers()) {
        const locations = u.connections.flatMap((c) => c.locations.map((l) => l.name))
        console.log(`${u.username}\t${u.dashboards.length} dashboards\t${locations.join(', ') || '-'}\tcreated ${new Date(u.created).toISOString().slice(0, 10)}`)
    }
} else if (command === 'delete' || command === 'password') {
    const user = store.userByName(name)
    if (!user) {
        console.error(`No user ${name}`)
        process.exit(1)
    }
    if (command === 'delete') {
        delete store.data.users[user.id]
        for (const [k, s] of Object.entries(store.data.sessions)) if (s.userId === user.id) delete store.data.sessions[k]
        for (const [k, s] of Object.entries(store.data.shares)) if (s.userId === user.id) delete store.data.shares[k]
        console.log(`Deleted ${name}`)
    } else {
        if (!value || value.length < 8) {
            console.error('Password must be at least 8 characters')
            process.exit(1)
        }
        user.passwordHash = hashPassword(value)
        console.log(`Password changed for ${name}`)
    }
    store.flush()
} else {
    console.log('Usage: node scripts/users.js list | delete <username> | password <username> <new password>')
}
