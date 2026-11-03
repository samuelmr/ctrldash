// Turns SmartThings device JSON into the compact shape the client uses:
//   { deviceId, label, room, category, online, components: { comp: { cap: { attr: {value, unit, timestamp} } } } }
// Housekeeping capabilities and bulky attributes are dropped so old iPads parse less JSON.

const IGNORED_CAPS = new Set([
    'healthCheck', 'refresh', 'configuration', 'firmwareUpdate', 'ocf', 'execute', 'polling', 'bridge', 'sensor',
    'actuator', 'custom.disabledCapabilities', 'custom.disabledComponents', 'samsungce.deviceIdentification',
    'samsungce.softwareUpdate', 'samsungce.driverVersion', 'samsungce.softwareVersion', 'samsungce.deviceInfo',
    'samsungvd.supportsFeatures', 'samsungvd.thingStatus', 'samsungvd.deviceCategory', 'custom.supportedOptions',
    'samsungce.customRecipe', 'samsungce.definedRecipe', 'samsungce.quickControl', 'demandResponseLoadControl',
    'logTrigger', 'samsungce.deviceApplicationsAndSettings', 'samsungce.softenerAutoReplenishment',
])
const IGNORED_PREFIXES = ['sec.']
const MAX_VALUE_JSON = 600

export function ignoredCapability(id) {
    return IGNORED_CAPS.has(id) || IGNORED_PREFIXES.some((p) => id.startsWith(p))
}

function categoryOf(categories) {
    const list = categories || []
    const user = list.find((c) => c.categoryType === 'user')
    return (user || list[0] || {}).name || ''
}

function attributes(status) {
    const out = {}
    for (const [name, v] of Object.entries(status || {})) {
        if (!v || typeof v !== 'object' || v.value === undefined || v.value === null) continue
        if (typeof v.value === 'object' && JSON.stringify(v.value).length > MAX_VALUE_JSON) continue
        const a = { value: v.value }
        if (v.unit) a.unit = v.unit
        if (v.timestamp) a.timestamp = v.timestamp
        out[name] = a
    }
    return out
}

export function normalizeDevice(raw, roomNames = {}) {
    const components = {}
    const componentInfo = {}
    for (const c of raw.components || []) {
        const caps = {}
        for (const cap of c.capabilities || []) {
            if (ignoredCapability(cap.id)) continue
            caps[cap.id] = attributes(cap.status)
        }
        components[c.id] = caps
        const info = {}
        if (c.label && c.label !== c.id) info.label = c.label
        const category = categoryOf(c.categories)
        if (category) info.category = category
        componentInfo[c.id] = info
    }
    const main = (raw.components || []).find((c) => c.id === 'main') || (raw.components || [])[0] || {}
    return {
        deviceId: raw.deviceId,
        label: raw.label || raw.name || 'Device',
        name: raw.name || '',
        model: [raw.manufacturerName, raw.deviceModel].filter((s) => s && !/^0[0-9A-F]{3}/.test(s)).join(' ') || raw.type || '',
        roomId: raw.roomId || null,
        room: roomNames[raw.roomId] || '',
        category: categoryOf(main.categories),
        type: raw.type || '',
        online: raw.healthState ? raw.healthState.state !== 'OFFLINE' : true,
        parentDeviceId: raw.parentDeviceId || null,
        components,
        componentInfo,
    }
}

// Applies GET /devices/{id}/status output to a raw device object in place.
export function applyStatus(raw, status) {
    for (const c of raw.components || []) {
        const comp = status?.components?.[c.id]
        if (!comp) continue
        for (const cap of c.capabilities || []) {
            if (comp[cap.id]) cap.status = comp[cap.id]
        }
    }
}
