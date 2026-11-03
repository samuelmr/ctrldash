// The client must run on Safari 9 (iPad 2, iOS 9.3.5): ES5 syntax only, and none of the
// newer browser APIs that Safari 9 lacks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as acorn from 'acorn'

const dir = path.resolve(import.meta.dirname, '../public/js')
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))

// API → why it's banned
const FORBIDDEN = [
    [/\bObject\.(values|entries|fromEntries)\(/, 'Object.values/entries (Safari 10.1+)'],
    [/\.includes\(/, 'Array/String#includes (Array: Safari 9.1 is unreliable; use indexOf)'],
    [/(^|[^.\w])fetch\(/, 'fetch (Safari 10.1+)'],
    [/\bIntl\./, 'Intl (Safari 10+)'],
    [/\.padStart\(|\.padEnd\(/, 'padStart/padEnd (Safari 10+)'],
    [/new URL\(/, 'URL constructor (Safari 10? use string parsing)'],
    [/\.(prepend|append|before|after|replaceWith)\(/, 'ChildNode/ParentNode methods (Safari 10+)'],
    [/querySelectorAll\([^)]*\)\.forEach/, 'NodeList#forEach (Safari 10+)'],
    [/(?<!\bU)\.closest\(/, 'Element#closest – use CD.u.closest'],
    [/\bArray\.from\(/, 'Array.from – keep to slice.call'],
    [/\bPointerEvent|pointerdown|pointermove|pointerup/, 'Pointer events (Safari 13+)'],
    [/<dialog|showModal\(/, '<dialog> (Safari 15.4+)'],
    [/\bstructuredClone\(/, 'structuredClone'],
    [/\?\?|\?\./, 'optional chaining / nullish coalescing'],
]

for (const file of files) {
    test(`${file} is ES5`, () => {
        const source = fs.readFileSync(path.join(dir, file), 'utf8')
        assert.doesNotThrow(() => acorn.parse(source, { ecmaVersion: 5, sourceType: 'script' }), file)
    })
    test(`${file} avoids APIs missing from Safari 9`, () => {
        const source = fs.readFileSync(path.join(dir, file), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/(^|[^:'"])\/\/.*$/gm, '$1')
        for (const [pattern, why] of FORBIDDEN) {
            const m = pattern.exec(source)
            assert.equal(m, null, `${file}: ${why} – found "${m && source.slice(Math.max(0, m.index - 30), m.index + 30)}"`)
        }
    })
}

test('CSS avoids features missing from Safari 9', () => {
    const css = fs.readFileSync(path.resolve(dir, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const banned = [
        [/(^|[\s;{])gap\s*:/, 'flexbox/grid gap'], [/\binset\s*:/, 'inset'], [/aspect-ratio\s*:/, 'aspect-ratio'],
        [/color-mix\(/, 'color-mix()'], [/@container/, 'container queries'], [/display\s*:\s*grid/, 'CSS grid'],
        [/hsla?\([^),]*\s\d/, 'space-separated hsl()'], [/place-items/, 'place-items'], [/(^|[\s;{])scale\s*:/, 'scale property'],
    ]
    for (const [pattern, why] of banned) {
        const m = pattern.exec(css)
        assert.equal(m, null, `app.css uses ${why}: "${m && css.slice(Math.max(0, m.index - 30), m.index + 40)}"`)
    }
})
