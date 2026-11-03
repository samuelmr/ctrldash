// Entry point: `npm start` (pm2: ecosystem.config.cjs).
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { log } from './log.js'

const config = loadConfig()
const { app, store } = createApp(config)

const server = app.listen(config.port, () => {
    log.info('Ctrl- listening', { port: config.port, publicUrl: config.publicUrl, fixtures: config.fixtures })
})
// Long-polls last 25 s; keep idle sockets a bit longer than that.
server.keepAliveTimeout = 65e3
server.headersTimeout = 70e3

function shutdown(signal) {
    log.info('Shutting down', { signal })
    store.flush()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
