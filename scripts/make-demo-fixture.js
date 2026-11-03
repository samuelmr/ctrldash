// Builds fixtures/demo/ (a fictional "Demo home") from the mock-up data, in the raw
// SmartThings API shape. Run: npm run fixtures:demo
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sandbox = { window: {} }
vm.runInNewContext(fs.readFileSync(path.join(root, 'mockups/assets/mock-data.js'), 'utf8'), sandbox)
const mock = sandbox.window.CD.mockDevices

const LOCATION_ID = 'demo-home'
const rooms = [...new Set(Object.values(mock).map((d) => d.room))].map((name, i) => ({ roomId: `demo-room-${i + 1}`, name, locationId: LOCATION_ID }))
const roomId = (name) => rooms.find((r) => r.name === name).roomId

const devices = Object.values(mock).map((d) => ({
    deviceId: `demo-${d.deviceId}`,
    name: d.model,
    label: d.label,
    manufacturerName: d.model.split(' ')[0],
    deviceModel: d.model.split(' ').slice(1).join(' '),
    locationId: LOCATION_ID,
    roomId: roomId(d.room),
    type: 'VIRTUAL',
    healthState: { state: d.online === false ? 'OFFLINE' : 'ONLINE' },
    components: Object.entries(d.components).map(([id, caps]) => ({
        id,
        label: id,
        categories: id === 'main' ? [{ name: d.category, categoryType: 'manufacturer' }] : [],
        capabilities: Object.entries(caps).map(([cap, attrs]) => ({ id: cap, version: 1, status: attrs })),
    })),
}))

const out = path.join(root, 'fixtures/demo')
fs.mkdirSync(out, { recursive: true })
const write = (name, data) => fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 1))
write('location.json', { locationId: LOCATION_ID, name: 'Demo home', latitude: 60.1699, longitude: 24.9384, timeZoneId: 'Europe/Helsinki', temperatureScale: 'C' })
write('rooms.json', rooms)
write('devices.json', devices)
write('scenes.json', [
    { sceneId: 'demo-scene-home', sceneName: 'At home', sceneIcon: '204' },
    { sceneId: 'demo-scene-away', sceneName: 'Away', sceneIcon: '205' },
    { sceneId: 'demo-scene-night', sceneName: 'Sleeping', sceneIcon: '206' },
])
write('modes.json', [
    { id: 'demo-mode-home', label: 'Home', name: 'Home' },
    { id: 'demo-mode-away', label: 'Away', name: 'Away' },
    { id: 'demo-mode-night', label: 'Night', name: 'Night' },
])
console.log(`Wrote ${devices.length} devices, ${rooms.length} rooms to ${out}`)
