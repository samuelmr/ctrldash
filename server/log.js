// Minimal structured logger; pm2 captures stdout/stderr.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }
const threshold = LEVELS[process.env.LOG_LEVEL] || LEVELS.info

function write(level, message, fields) {
    if (LEVELS[level] < threshold) return
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}` +
        (fields && Object.keys(fields).length ? ' ' + JSON.stringify(fields) : '')
    if (LEVELS[level] >= LEVELS.warn) console.error(line)
    else console.log(line)
}

export const log = {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
}
