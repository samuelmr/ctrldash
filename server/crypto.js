// Password hashing, random tokens and authenticated encryption for secrets at rest.
import crypto from 'node:crypto'

const SCRYPT = { N: 16384, r: 8, p: 1 }

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url')
export const randomId = () => crypto.randomBytes(9).toString('base64url')
export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

export function hashPassword(password) {
    const salt = crypto.randomBytes(16)
    const hash = crypto.scryptSync(password, salt, 64, SCRYPT)
    return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function verifyPassword(password, stored) {
    const [scheme, salt, hash] = String(stored || '').split('$')
    if (scheme !== 'scrypt' || !salt || !hash) return false
    const expected = Buffer.from(hash, 'base64')
    const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, SCRYPT)
    return crypto.timingSafeEqual(actual, expected)
}

export function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false
    const x = Buffer.from(a)
    const y = Buffer.from(b)
    return x.length === y.length && crypto.timingSafeEqual(x, y)
}

// AES-256-GCM. Values are JSON-serialised, so any shape can be stored.
export function createCipher(secretKey) {
    const key = crypto.createHash('sha256').update(secretKey).digest()
    return {
        encrypt(value) {
            const iv = crypto.randomBytes(12)
            const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
            const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
            return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':')
        },
        decrypt(blob) {
            const [version, iv, tag, data] = String(blob || '').split(':')
            if (version !== 'v1') throw new Error('Unknown secret format')
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
            decipher.setAuthTag(Buffer.from(tag, 'base64'))
            const text = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')
            return JSON.parse(text)
        },
    }
}
