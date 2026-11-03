// Fixture locations: canned SmartThings responses served from fixtures/<name>/. Used for
// development and for the "Demo home" location, so the UI can be tried without a
// SmartThings account. Commands are simulated by updating the in-memory state.
import fs from 'node:fs'
import path from 'node:path'

const read = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback)

export class FixtureApi {
    constructor({ dir, names }) {
        this.locations = new Map()
        for (const name of names) {
            const base = path.join(dir, name)
            if (!fs.existsSync(path.join(base, 'location.json'))) continue
            const location = read(path.join(base, 'location.json'))
            this.locations.set(location.locationId, {
                name,
                location,
                devices: read(path.join(base, 'devices.json'), []),
                rooms: read(path.join(base, 'rooms.json'), []),
                scenes: read(path.join(base, 'scenes.json'), []),
                modes: read(path.join(base, 'modes.json'), []),
                currentMode: null,
            })
        }
        for (const loc of this.locations.values()) loc.currentMode = loc.modes[0] || null
    }

    list() {
        return [...this.locations.values()].map((l) => ({ fixture: l.name, ...l.location }))
    }

    loc(locationId) {
        const loc = this.locations.get(locationId)
        if (!loc) throw new Error(`Unknown fixture location ${locationId}`)
        return loc
    }

    device(deviceId) {
        for (const loc of this.locations.values()) {
            const d = loc.devices.find((x) => x.deviceId === deviceId)
            if (d) return d
        }
        throw Object.assign(new Error('Device not found'), { status: 404 })
    }

    async devices(conn, locationId) {
        return structuredClone(this.loc(locationId).devices)
    }
    async deviceStatus(conn, deviceId) {
        const d = this.device(deviceId)
        const components = {}
        for (const c of d.components) {
            components[c.id] = {}
            for (const cap of c.capabilities) components[c.id][cap.id] = structuredClone(cap.status || {})
        }
        return { components }
    }
    async deviceHealth(conn, deviceId) {
        return this.device(deviceId).healthState || { state: 'ONLINE' }
    }
    async location(conn, locationId) {
        return this.loc(locationId).location
    }
    async rooms(conn, locationId) {
        return this.loc(locationId).rooms
    }
    async scenes(conn, locationId) {
        return this.loc(locationId).scenes
    }
    async executeScene() {
        return { status: 'success' }
    }
    async modes(conn, locationId) {
        return this.loc(locationId).modes
    }
    async currentMode(conn, locationId) {
        return this.loc(locationId).currentMode || {}
    }
    async setMode(conn, locationId, modeId) {
        const loc = this.loc(locationId)
        loc.currentMode = loc.modes.find((m) => m.id === modeId) || loc.currentMode
        return loc.currentMode
    }

    async command(conn, deviceId, commands) {
        const d = this.device(deviceId)
        if (d.healthState?.state === 'OFFLINE') throw Object.assign(new Error('Device is offline'), { status: 409 })
        for (const cmd of commands) simulate(d, cmd)
        return { results: commands.map(() => ({ status: 'ACCEPTED' })) }
    }
}

function attr(device, componentId, capabilityId) {
    const comp = device.components.find((c) => c.id === (componentId || 'main'))
    const cap = comp && comp.capabilities.find((c) => c.id === capabilityId)
    if (!cap) return null
    cap.status = cap.status || {}
    return (name, value, unit) => {
        cap.status[name] = { value, timestamp: new Date().toISOString(), ...(unit ? { unit } : {}) }
    }
}

// The subset of SmartThings commands the UI sends, with the attribute changes a real device reports.
function simulate(device, { component, capability, command, arguments: args = [] }) {
    const set = attr(device, component, capability)
    if (!set) return
    const also = (cap, name, value, unit) => {
        const s = attr(device, component, cap)
        if (s) s(name, value, unit)
    }
    switch (`${capability}.${command}`) {
        case 'switch.on': return set('switch', 'on')
        case 'switch.off': return set('switch', 'off')
        case 'switchLevel.setLevel':
            set('level', args[0], '%')
            return also('switch', 'switch', args[0] > 0 ? 'on' : 'off')
        case 'colorTemperature.setColorTemperature': return set('colorTemperature', args[0], 'K')
        case 'colorControl.setHue': return set('hue', args[0])
        case 'colorControl.setSaturation': return set('saturation', args[0])
        case 'colorControl.setColor':
            set('hue', args[0]?.hue)
            return set('saturation', args[0]?.saturation)
        case 'lock.lock': return set('lock', 'locked')
        case 'lock.unlock': return set('lock', 'unlocked')
        case 'windowShade.open':
            set('windowShade', 'open')
            return also('windowShadeLevel', 'shadeLevel', 100, '%')
        case 'windowShade.close':
            set('windowShade', 'closed')
            return also('windowShadeLevel', 'shadeLevel', 0, '%')
        case 'windowShadeLevel.setShadeLevel':
            set('shadeLevel', args[0], '%')
            return also('windowShade', 'windowShade', args[0] === 0 ? 'closed' : args[0] === 100 ? 'open' : 'partially open')
        case 'thermostatHeatingSetpoint.setHeatingSetpoint': return set('heatingSetpoint', args[0], 'C')
        case 'thermostatCoolingSetpoint.setCoolingSetpoint': return set('coolingSetpoint', args[0], 'C')
        case 'thermostatMode.setThermostatMode': return set('thermostatMode', args[0])
        case 'audioVolume.setVolume': return set('volume', args[0], '%')
        case 'audioMute.mute': return set('mute', 'muted')
        case 'audioMute.unmute': return set('mute', 'unmuted')
        case 'mediaPlayback.play': return set('playbackStatus', 'playing')
        case 'mediaPlayback.pause': return set('playbackStatus', 'paused')
        case 'mediaPlayback.stop': return set('playbackStatus', 'stopped')
    }
}
