// Builds public/icons.svg: a sprite of the Material Symbols (Rounded, weight 400) the client
// uses, outline + filled variants. Icon names are found by scanning the client code for
// string literals that match an icon file. Run: npm run icons
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const iconDir = path.join(root, 'node_modules/@material-symbols/svg-400/rounded')
const sources = [
    ...fs.readdirSync(path.join(root, 'public/js')).map((f) => path.join(root, 'public/js', f)),
    path.join(root, 'public/index.html'),
]

const ALWAYS = ['help', 'info', 'close', 'dashboard_customize']
const names = new Set(ALWAYS)
for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?<=['"])([a-z0-9_]{2,40})(?=['"])/g)) {
        if (fs.existsSync(path.join(iconDir, `${m[1]}.svg`))) names.add(m[1])
    }
    for (const m of text.matchAll(/#i-([a-z0-9_]+)/g)) names.add(m[1])
}

function symbol(id, file) {
    const svg = fs.readFileSync(file, 'utf8')
    const viewBox = /viewBox="([^"]+)"/.exec(svg)[1]
    const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
    return `<symbol id="i-${id}" viewBox="${viewBox}">${inner}</symbol>`
}

const symbols = []
const missing = []
for (const name of [...names].sort()) {
    const outline = path.join(iconDir, `${name}.svg`)
    if (!fs.existsSync(outline)) {
        missing.push(name)
        continue
    }
    symbols.push(symbol(name, outline))
    const filled = path.join(iconDir, `${name}-fill.svg`)
    if (fs.existsSync(filled)) symbols.push(symbol(`${name}-fill`, filled))
}
const out = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${symbols.join('')}</svg>\n`
fs.writeFileSync(path.join(root, 'public/icons.svg'), out)
console.log(`icons.svg: ${names.size - missing.length} icons, ${symbols.length} symbols, ${(out.length / 1024).toFixed(0)} KB`)
if (missing.length) console.log('Not found in Material Symbols:', missing.join(', '))
