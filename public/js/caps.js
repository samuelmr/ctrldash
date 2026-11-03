/*
 * SmartThings capability registry: how each capability is shown and controlled.
 * Capabilities are addressed as "component/capability" refs (e.g. "rgb/switch"), because
 * real devices spread capabilities over components.
 *
 * Entry fields:
 *   attr      primary attribute          category  string or fn(dev) → CD.categories key
 *   icon      fn(value, dev) → icon      format    fn(value, attrObj) → {value, unit}
 *   text      fn(value) → string         active    fn(value) → bool (tile is "on")
 *   warning   fn(value) → bool           alert     fn(value) → bool (tile turns red)
 *   toggle    fn(value) → next value     command   fn(value) → {command, arguments}
 *   control   details-sheet control kind meta      show "x min ago" under the value
 */
(function () {
  'use strict';
  var U = CD.u;

  CD.categories = {
    light: { label: 'Lighting', hue: 46 },
    energy: { label: 'Energy', hue: 30 },
    climate: { label: 'Climate', hue: 12 },
    water: { label: 'Humidity & water', hue: 200 },
    air: { label: 'Air quality', hue: 85 },
    security: { label: 'Security', hue: 330 },
    presence: { label: 'Presence', hue: 265 },
    media: { label: 'Media', hue: 285 },
    generic: { label: 'Other', hue: 210 },
    link: { label: 'Links', hue: 228 },
    widget: { label: 'Widgets', hue: 200 }
  };

  CD.deviceIcons = {
    Light: 'lightbulb', Switch: 'toggle_on', SmartPlug: 'outlet', Television: 'tv', AirConditioner: 'heat_pump',
    SmartLock: 'lock', ContactSensor: 'door_front', MotionSensor: 'motion_sensor_active', SmokeDetector: 'detector_smoke',
    LeakSensor: 'water_drop', MultiFunctionalSensor: 'sensors', TempHumiditySensor: 'device_thermostat',
    MobilePresence: 'mobile', PresenceSensor: 'location_on', RemoteController: 'settings_remote', Button: 'radio_button_checked',
    Blind: 'blinds', AirQualityDetector: 'air', Meter: 'electric_meter', CurbPowerMeter: 'electric_meter',
    Thermostat: 'thermostat', Refrigerator: 'kitchen', Oven: 'oven_gen', Dishwasher: 'dishwasher_gen', Washer: 'local_laundry_service',
    Dryer: 'local_laundry_service', NetworkAudio: 'speaker', Camera: 'videocam', Hub: 'hub', LightSensor: 'light_mode',
    SoundSensor: 'hearing', GenericSensor: 'sensors', Others: 'devices'
  };

  // Virtual switches like "Samuel kotona" / "Lauri paikalla" model presence.
  CD.presenceLike = function (dev) {
    var main = dev && dev.components && dev.components.main;
    return !!main && !!main['switch'] && /\b(kotona|paikalla|at home|is home|present)\b/i.test(dev.label || '');
  };
  // Dimmable plugs and dimmer switches nearly always drive lamps.
  CD.lightLike = function (dev) {
    if (!dev) return false;
    if (dev.category === 'Light') return true;
    if (!/^(Switch|SmartPlug)$/.test(dev.category || '')) return false;
    var main = dev.components && dev.components.main;
    return !!main && !!(main.switchLevel || main.colorTemperature || main.colorControl);
  };
  CD.deviceIcon = function (dev) {
    if (!dev) return 'devices';
    if (dev.icon) return dev.icon;
    if (CD.presenceLike(dev)) return 'person';
    if (CD.lightLike(dev)) return 'lightbulb';
    return CD.deviceIcons[dev.category] || 'devices';
  };

  function fixed(digits, unit) {
    return function (v) { return { value: U.num(v, digits), unit: unit }; };
  }
  function degrees(digits) {
    return function (v, a) {
      var d = digits === undefined ? (Math.round(v) === v ? 0 : 1) : digits;
      return { value: U.num(v, d), unit: '°' + ((a && a.unit) || 'C') };
    };
  }
  function hueName(deg) {
    var names = [[15, 'Red'], [40, 'Orange'], [68, 'Yellow'], [160, 'Green'], [195, 'Cyan'], [250, 'Blue'], [290, 'Purple'], [335, 'Pink'], [361, 'Red']];
    for (var i = 0; i < names.length; i++) if (deg < names[i][0]) return names[i][1];
    return 'Red';
  }
  CD.hueName = hueName;
  // SmartThings colorControl hue/saturation are 0–100.
  CD.stColor = function (hue, sat) {
    return 'hsl(' + Math.round((hue || 0) * 3.6) + ', ' + (sat === undefined || sat === null ? 80 : Math.round(sat)) + '%, 55%)';
  };
  function cmd(command, args) { return { command: command, arguments: args || [] }; }

  var C = CD.caps = {};
  C['switch'] = {
    label: 'Switch', attr: 'switch',
    category: function (d) {
      if (CD.presenceLike(d)) return 'presence';
      return CD.lightLike(d) ? 'light' : 'energy';
    },
    icon: function (v, d) {
      if (CD.presenceLike(d)) return v === 'on' ? 'person' : 'person_off';
      if (d && (d.icon || CD.lightLike(d) || CD.deviceIcons[d.category])) return CD.deviceIcon(d);
      return v === 'on' ? 'toggle_on' : 'toggle_off';
    },
    text: function (v, d) {
      if (CD.presenceLike(d)) return v === 'on' ? 'Home' : 'Away';
      return v === 'on' ? 'On' : 'Off';
    },
    active: function (v) { return v === 'on'; },
    toggle: function (v) { return v === 'on' ? 'off' : 'on'; },
    toggleLabel: 'turn on / off',
    command: function (v) { return cmd(v === 'on' ? 'on' : 'off'); },
    control: 'toggle'
  };
  C.switchLevel = {
    label: 'Level', attr: 'level', unit: '%', category: 'light',
    icon: function () { return 'brightness_6'; }, format: fixed(0, '%'),
    command: function (v) { return cmd('setLevel', [Math.round(v)]); }, control: 'level'
  };
  C.colorControl = {
    label: 'Color', attr: 'hue', category: 'light',
    icon: function () { return 'palette'; },
    format: function (v) { return { value: hueName(v * 3.6), unit: '' }; },
    command: function (v) { return cmd('setColor', [{ hue: v, saturation: 90 }]); }, control: 'color'
  };
  C.colorTemperature = {
    label: 'Color temperature', attr: 'colorTemperature', unit: 'K', category: 'light',
    icon: function () { return 'wb_incandescent'; }, format: fixed(0, 'K'),
    command: function (v) { return cmd('setColorTemperature', [Math.round(v)]); }, control: 'ct'
  };
  C.powerMeter = {
    label: 'Power', attr: 'power', unit: 'W', category: 'energy',
    icon: function () { return 'bolt'; },
    format: function (v) {
      return v >= 1000 ? { value: U.num(v / 1000, 2), unit: 'kW' } : { value: U.num(v, v > 0 && v < 10 ? 1 : 0), unit: 'W' };
    }
  };
  C.energyMeter = {
    label: 'Energy', attr: 'energy', unit: 'kWh', category: 'energy',
    icon: function () { return 'electric_meter'; },
    format: function (v) { return { value: U.num(v, v >= 1000 ? 0 : 1), unit: 'kWh' }; }
  };
  C.powerConsumptionReport = {
    label: 'Energy report', attr: 'powerConsumption', category: 'energy',
    icon: function () { return 'electric_meter'; },
    format: function (v) { return v && typeof v.energy === 'number' ? { value: U.num(v.energy / 1000, 1), unit: 'kWh' } : { value: '—', unit: '' }; }
  };
  C.voltageMeasurement = { label: 'Voltage', attr: 'voltage', unit: 'V', category: 'energy', icon: function () { return 'bolt'; }, format: fixed(0, 'V') };
  C.currentMeasurement = { label: 'Current', attr: 'current', unit: 'A', category: 'energy', icon: function () { return 'bolt'; }, format: fixed(1, 'A') };
  C.temperatureMeasurement = {
    label: 'Temperature', attr: 'temperature', unit: 'C', category: 'climate',
    icon: function () { return 'device_thermostat'; }, format: degrees(1)
  };
  C.relativeHumidityMeasurement = {
    label: 'Humidity', attr: 'humidity', unit: '%', category: 'water',
    icon: function () { return 'humidity_percentage'; }, format: fixed(0, '%')
  };
  C.dewPoint = { label: 'Dew point', attr: 'dewpoint', unit: 'C', category: 'water', icon: function () { return 'dew_point'; }, format: degrees(1) };
  C.carbonDioxideMeasurement = {
    label: 'CO₂', attr: 'carbonDioxide', unit: 'ppm', category: 'air',
    icon: function () { return 'co2'; }, format: fixed(0, 'ppm'), warning: function (v) { return v > 1200; }
  };
  C.airQualitySensor = {
    label: 'Air quality', attr: 'airQuality', unit: 'CAQI', category: 'air',
    icon: function () { return 'air'; }, format: fixed(0, 'CAQI'), warning: function (v) { return v > 75; }
  };
  C.moldHealthConcern = {
    label: 'Mold risk', attr: 'moldHealthConcern', category: 'water',
    icon: function () { return 'humidity_high'; }, text: function (v) { return U.title(String(v).replace(/([A-Z])/g, ' $1').toLowerCase()); },
    warning: function (v) { return v === 'unhealthy' || v === 'moderate'; }
  };
  C.illuminanceMeasurement = {
    label: 'Illuminance', attr: 'illuminance', unit: 'lux', category: 'light',
    icon: function () { return 'light_mode'; }, format: fixed(0, 'lx')
  };
  C.contactSensor = {
    label: 'Contact', attr: 'contact', category: 'security',
    icon: function (v, d) {
      if (d && /ikkun|window/i.test(d.label)) return 'window';
      if (d && d.category === 'Refrigerator') return 'kitchen';
      return v === 'open' ? 'door_open' : 'door_front';
    },
    text: function (v) { return v === 'open' ? 'Open' : 'Closed'; },
    active: function (v) { return v === 'open'; }, meta: true
  };
  C.motionSensor = {
    label: 'Motion', attr: 'motion', category: 'security',
    icon: function (v) { return v === 'active' ? 'motion_sensor_active' : 'motion_sensor_idle'; },
    text: function (v) { return v === 'active' ? 'Motion' : 'Clear'; },
    active: function (v) { return v === 'active'; }, meta: true
  };
  C.accelerationSensor = {
    label: 'Vibration', attr: 'acceleration', category: 'security',
    icon: function () { return 'sensors'; },
    text: function (v) { return v === 'active' ? 'Moving' : 'Still'; }, meta: true
  };
  C.presenceSensor = {
    label: 'Presence', attr: 'presence', category: 'presence',
    icon: function (v) { return v === 'present' ? 'person' : 'person_off'; },
    text: function (v) { return v === 'present' ? 'Home' : 'Away'; },
    active: function (v) { return v === 'present'; }, meta: true
  };
  C.lock = {
    label: 'Lock', attr: 'lock', category: 'security',
    icon: function (v) { return v === 'locked' ? 'lock' : 'lock_open'; },
    text: function (v) { return { locked: 'Locked', unlocked: 'Unlocked' }[v] || U.title(v); },
    active: function (v) { return v === 'unlocked'; },
    toggle: function (v) { return v === 'locked' ? 'unlocked' : 'locked'; },
    toggleLabel: 'lock / unlock',
    command: function (v) { return cmd(v === 'locked' ? 'lock' : 'unlock'); },
    confirm: function (next, d) { return next === 'unlocked' ? { title: 'Unlock ' + d.label + '?', text: 'The door will be unlocked right away.', ok: 'Unlock' } : null; },
    control: 'lock'
  };
  C.battery = {
    label: 'Battery', attr: 'battery', unit: '%', category: 'generic',
    icon: function (v) { return v >= 90 ? 'battery_full' : v >= 60 ? 'battery_5_bar' : v >= 35 ? 'battery_3_bar' : v >= 20 ? 'battery_1_bar' : 'battery_alert'; },
    format: fixed(0, '%'), warning: function (v) { return v < 20; }
  };
  C.button = {
    label: 'Button', attr: 'button', category: 'generic',
    icon: function (v) { return /up/.test(v) ? 'arrow_circle_up' : /down/.test(v) ? 'arrow_circle_down' : 'radio_button_checked'; },
    text: function (v) { return U.title(String(v).replace(/_/g, ' ')); }, meta: true
  };
  C.smokeDetector = {
    label: 'Smoke', attr: 'smoke', category: 'security',
    icon: function () { return 'detector_smoke'; },
    text: function (v) { return { clear: 'Clear', detected: 'Smoke!', tested: 'Tested' }[v] || U.title(v); },
    alert: function (v) { return v === 'detected'; }
  };
  C.carbonMonoxideDetector = {
    label: 'Carbon monoxide', attr: 'carbonMonoxide', category: 'security',
    icon: function () { return 'detector_co'; },
    text: function (v) { return { clear: 'Clear', detected: 'CO!', tested: 'Tested' }[v] || U.title(v); },
    alert: function (v) { return v === 'detected'; }
  };
  C.waterSensor = {
    label: 'Water leak', attr: 'water', category: 'water',
    icon: function (v) { return v === 'wet' ? 'water_damage' : 'water_drop'; },
    text: function (v) { return v === 'wet' ? 'Leak!' : 'Dry'; },
    alert: function (v) { return v === 'wet'; }
  };
  C.tamperAlert = {
    label: 'Tamper', attr: 'tamper', category: 'security',
    icon: function () { return 'shield'; }, text: function (v) { return v === 'detected' ? 'Tampered!' : 'OK'; },
    warning: function (v) { return v === 'detected'; }
  };
  C.temperatureAlarm = {
    label: 'Temperature alarm', attr: 'temperatureAlarm', category: 'security',
    icon: function () { return 'local_fire_department'; },
    text: function (v) { return v === 'cleared' ? 'OK' : U.title(String(v).replace(/([A-Z])/g, ' $1').toLowerCase()); },
    alert: function (v) { return v !== 'cleared'; }
  };
  C.soundSensor = {
    label: 'Sound', attr: 'sound', category: 'security',
    icon: function () { return 'hearing'; }, text: function (v) { return v === 'detected' ? 'Sound' : 'Quiet'; },
    active: function (v) { return v === 'detected'; }, meta: true
  };
  C.thermostatHeatingSetpoint = {
    label: 'Heating setpoint', attr: 'heatingSetpoint', unit: 'C', category: 'climate',
    icon: function () { return 'thermostat'; }, format: degrees(),
    command: function (v) { return cmd('setHeatingSetpoint', [v]); }, control: 'setpoint', step: 0.5, min: 5, max: 35
  };
  C.thermostatCoolingSetpoint = {
    label: 'Cooling setpoint', attr: 'coolingSetpoint', unit: 'C', category: 'climate',
    icon: function () { return 'ac_unit'; }, format: degrees(),
    command: function (v) { return cmd('setCoolingSetpoint', [v]); }, control: 'setpoint', step: 0.5, min: -30, max: 35
  };
  C.thermostatMode = {
    label: 'Thermostat mode', attr: 'thermostatMode', category: 'climate',
    icon: function (v) { return v === 'off' ? 'mode_off_on' : 'thermostat'; },
    text: function (v) { return U.title(v); }, active: function (v) { return v !== 'off'; },
    command: function (v) { return cmd('setThermostatMode', [v]); }, control: 'mode',
    options: function (comp) {
      var s = comp && comp.thermostatMode && comp.thermostatMode.supportedThermostatModes;
      return s && s.value && s.value.length ? s.value : ['heat', 'auto', 'off'];
    }
  };
  C.thermostatOperatingState = {
    label: 'Operating state', attr: 'thermostatOperatingState', category: 'climate',
    icon: function () { return 'heat'; }, text: function (v) { return U.title(v); },
    active: function (v) { return v === 'heating' || v === 'cooling'; }
  };
  C.windowShade = {
    label: 'Shade', attr: 'windowShade', category: 'generic',
    icon: function (v) { return v === 'closed' ? 'blinds_closed' : 'blinds'; },
    text: function (v) { return { open: 'Open', closed: 'Closed', 'partially open': 'Partial', opening: 'Opening', closing: 'Closing' }[v] || U.title(v); },
    active: function (v) { return v !== 'closed'; },
    toggle: function (v) { return v === 'closed' ? 'open' : 'closed'; },
    toggleLabel: 'open / close',
    command: function (v) { return cmd(v === 'open' ? 'open' : v === 'closed' ? 'close' : 'pause'); }, control: 'shade'
  };
  C.windowShadeLevel = {
    label: 'Shade level', attr: 'shadeLevel', unit: '%', category: 'generic',
    icon: function () { return 'roller_shades'; }, format: fixed(0, '%'),
    command: function (v) { return cmd('setShadeLevel', [Math.round(v)]); }, control: 'level'
  };
  C.audioVolume = {
    label: 'Volume', attr: 'volume', unit: '%', category: 'media',
    icon: function () { return 'volume_up'; }, format: fixed(0, '%'),
    command: function (v) { return cmd('setVolume', [Math.round(v)]); }, control: 'level'
  };
  C.audioMute = {
    label: 'Mute', attr: 'mute', category: 'media',
    icon: function (v) { return v === 'muted' ? 'volume_off' : 'volume_up'; },
    text: function (v) { return v === 'muted' ? 'Muted' : 'Sound on'; },
    toggle: function (v) { return v === 'muted' ? 'unmuted' : 'muted'; },
    command: function (v) { return cmd(v === 'muted' ? 'mute' : 'unmute'); }, control: 'toggle',
    activeFor: 'unmuted', active: function (v) { return v === 'unmuted'; }
  };
  C.mediaPlayback = {
    label: 'Playback', attr: 'playbackStatus', category: 'media',
    icon: function (v) { return v === 'playing' ? 'play_circle' : 'pause_circle'; },
    text: function (v) { return U.title(v); }, active: function (v) { return v === 'playing'; },
    toggle: function (v) { return v === 'playing' ? 'paused' : 'playing'; },
    command: function (v) { return cmd(v === 'playing' ? 'play' : 'pause'); }, control: 'toggle'
  };
  C.tvChannel = { label: 'Channel', attr: 'tvChannel', category: 'media', icon: function () { return 'live_tv'; }, text: function (v) { return String(v); } };
  C.mediaInputSource = { label: 'Input', attr: 'inputSource', category: 'media', icon: function () { return 'input'; }, text: function (v) { return String(v); } };
  C.signalStrength = { label: 'Signal', attr: 'rssi', unit: 'dBm', category: 'generic', icon: function () { return 'signal_cellular_alt'; }, format: fixed(0, 'dBm') };

  // Appliances
  function machine(label, icon) {
    return {
      label: label, attr: 'machineState', category: 'energy',
      icon: function () { return icon; },
      text: function (v) { return { run: 'Running', stop: 'Idle', pause: 'Paused' }[v] || U.title(v); },
      active: function (v) { return v === 'run'; },
      meta: function (a, comp, capId) {
        var done = comp && comp[capId] && comp[capId].completionTime;
        return a && a.value === 'run' && done && done.value ? 'ready ' + U.time(done.value) : '';
      }
    };
  }
  C.washerOperatingState = machine('Washer', 'local_laundry_service');
  C.dryerOperatingState = machine('Dryer', 'local_laundry_service');
  C.dishwasherOperatingState = machine('Dishwasher', 'dishwasher_gen');
  C.ovenOperatingState = machine('Oven', 'oven_gen');
  C['signalahead13665.applianceoperationstatesv2'] = {
    label: 'Program state', attr: 'operationState', category: 'energy',
    icon: function () { return 'dishwasher_gen'; },
    text: function (v) { return U.title(String(v).replace(/_/g, ' ')); },
    active: function (v) { return /^run/i.test(v); }
  };
  C['samsungce.doorState'] = { label: 'Door', attr: 'doorState', category: 'security', icon: function () { return 'door_open'; }, text: function (v) { return U.title(v); } };

  // Your own spot price connector (beachprepare14195.spotPrice): price c/kWh + rank 1–96.
  C['beachprepare14195.spotPrice'] = {
    label: 'Spot price', attr: 'price', unit: 'c/kWh', category: 'energy',
    icon: function () { return 'euro'; },
    format: function (v, a) { return { value: U.num(v, 2), unit: (a && a.unit) || 'c/kWh' }; },
    hue: function (comp) {
      var r = comp && comp['beachprepare14195.spotPrice'] && comp['beachprepare14195.spotPrice'].rank;
      if (!r || typeof r.value !== 'number') return null;
      return r.value <= 24 ? 120 : r.value <= 72 ? 46 : 0;
    },
    warning: function (v) { return v > 25; },
    meta: function (a, comp) {
      var r = comp && comp['beachprepare14195.spotPrice'] && comp['beachprepare14195.spotPrice'].rank;
      return r && typeof r.value === 'number' ? 'rank ' + r.value + ' / 96' : '';
    }
  };

  // ---- generic fallback for unknown (often custom) capabilities ----
  function prettyCap(id) {
    var name = id.indexOf('.') >= 0 ? id.slice(id.indexOf('.') + 1) : id;
    name = name.replace(/v\d+$/, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2');
    return U.title(name.toLowerCase());
  }
  function scalarAttr(attrs, capId) {
    var keys = Object.keys(attrs || {});
    var tail = capId.split('.').pop().toLowerCase();
    var best = null;
    U.each(keys, function (k) {
      var v = attrs[k] && attrs[k].value;
      if (typeof v !== 'number' && typeof v !== 'string' && typeof v !== 'boolean') return;
      if (/^supported|range$|^available/i.test(k)) return;
      if (!best || tail.indexOf(k.toLowerCase()) >= 0) best = k;
    });
    return best;
  }
  var genericCache = {};
  CD.capEntry = function (capId, attrs) {
    if (C[capId]) return C[capId];
    var attr = scalarAttr(attrs, capId);
    if (!attr) return null;
    var key = capId + '|' + attr;
    if (!genericCache[key]) {
      genericCache[key] = {
        generic: true, label: prettyCap(capId), attr: attr, category: 'generic',
        icon: function () { return 'sensors'; },
        format: function (v, a) {
          if (typeof v === 'number') {
            var unit = a && a.unit ? (a.unit === 'C' || a.unit === 'F' ? '°' + a.unit : a.unit) : '';
            return { value: U.num(v, Math.round(v) === v ? 0 : 1), unit: unit };
          }
          return { value: U.title(String(v).replace(/_/g, ' ')), unit: '' };
        }
      };
    }
    return genericCache[key];
  };

  // ---- reading device state ----
  CD.splitRef = function (ref) {
    var i = String(ref || '').indexOf('/');
    return i < 0 ? { comp: 'main', cap: ref } : { comp: ref.slice(0, i), cap: ref.slice(i + 1) };
  };
  CD.compOf = function (dev, ref) {
    var r = CD.splitRef(ref);
    return dev && dev.components && dev.components[r.comp];
  };
  CD.entryOf = function (dev, ref) {
    var r = CD.splitRef(ref);
    var comp = CD.compOf(dev, ref);
    if (!comp || !comp[r.cap]) return null;
    return CD.capEntry(r.cap, comp[r.cap]);
  };
  CD.read = function (dev, ref) {
    var r = CD.splitRef(ref);
    var comp = CD.compOf(dev, ref);
    var entry = CD.entryOf(dev, ref);
    return entry && comp[r.cap] ? comp[r.cap][entry.attr] : undefined;
  };
  CD.formatRef = function (dev, ref) {
    var entry = CD.entryOf(dev, ref);
    var a = CD.read(dev, ref);
    if (!entry || !a || a.value === undefined || a.value === null) return { value: '—', unit: '' };
    if (entry.format) return entry.format(a.value, a);
    return { value: entry.text(a.value, dev), unit: '' };
  };
  CD.catOf = function (entry, dev) {
    var c = entry && entry.category;
    return typeof c === 'function' ? c(dev) : (c || 'generic');
  };
  CD.compLabel = function (dev, comp) {
    if (comp === 'main') return 'Main';
    var info = dev && dev.componentInfo && dev.componentInfo[comp];
    if (info && info.label) return info.label;
    return U.title(comp.replace(/^(\D+)(\d+)$/, '$1 $2'));
  };

  // Every displayable capability of a device, main component first.
  CD.refsOf = function (dev) {
    var out = [];
    if (!dev) return out;
    var comps = Object.keys(dev.components || {}).sort(function (a, b) { return a === 'main' ? -1 : b === 'main' ? 1 : a < b ? -1 : 1; });
    U.each(comps, function (comp) {
      var caps = dev.components[comp];
      U.each(Object.keys(caps), function (cap) {
        if (CD.capEntry(cap, caps[cap])) out.push(comp + '/' + cap);
      });
    });
    return out;
  };

  var PRIMARY_ORDER = ['switch', 'lock', 'windowShade', 'smokeDetector', 'waterSensor', 'beachprepare14195.spotPrice',
    'washerOperatingState', 'dryerOperatingState', 'signalahead13665.applianceoperationstatesv2', 'contactSensor', 'motionSensor',
    'presenceSensor', 'thermostatHeatingSetpoint', 'temperatureMeasurement', 'carbonDioxideMeasurement', 'airQualitySensor',
    'powerMeter', 'relativeHumidityMeasurement', 'button', 'switchLevel', 'battery'];
  var SECONDARY_DEFAULTS = {
    'switch': ['switchLevel', 'powerMeter', 'colorControl'],
    lock: ['battery'],
    windowShade: ['windowShadeLevel'],
    thermostatHeatingSetpoint: ['temperatureMeasurement', 'thermostatMode'],
    temperatureMeasurement: ['relativeHumidityMeasurement'],
    carbonDioxideMeasurement: ['temperatureMeasurement', 'relativeHumidityMeasurement'],
    motionSensor: ['temperatureMeasurement'],
    powerMeter: ['energyMeter'],
    contactSensor: ['temperatureMeasurement']
  };
  CD.defaultPrimary = function (dev) {
    var refs = CD.refsOf(dev);
    // Thermostats (e.g. floor heating) also have a switch; the setpoint is what matters.
    if (dev && /Thermostat|AirConditioner/.test(dev.category || '')) {
      var sp = CD.findRef(dev, 'thermostatHeatingSetpoint', 'main');
      if (sp) return sp;
    }
    if (dev && dev.category === 'Refrigerator') {
      // A freezer's "cooler" compartment may report nothing; use the first one with a reading.
      var comps = ['cooler', 'freezer', 'main'];
      for (var c = 0; c < comps.length; c++) {
        var ref = comps[c] + '/temperatureMeasurement';
        var a = refs.indexOf(ref) >= 0 && CD.read(dev, ref);
        if (a && typeof a.value === 'number') return ref;
      }
    }
    for (var i = 0; i < PRIMARY_ORDER.length; i++) {
      for (var j = 0; j < refs.length; j++) if (CD.splitRef(refs[j]).cap === PRIMARY_ORDER[i]) return refs[j];
    }
    return refs[0] || null;
  };
  // Prefers the primary's component, then main, then any component.
  CD.findRef = function (dev, cap, preferComp) {
    var refs = CD.refsOf(dev);
    var order = [preferComp + '/' + cap, 'main/' + cap];
    for (var i = 0; i < order.length; i++) if (refs.indexOf(order[i]) >= 0) return order[i];
    return U.find(refs, function (r) { return CD.splitRef(r).cap === cap; });
  };
  CD.defaultSecondary = function (dev, primary) {
    var p = CD.splitRef(primary);
    var out = [];
    U.each(SECONDARY_DEFAULTS[p.cap] || [], function (cap) {
      var ref = CD.findRef(dev, cap, p.comp);
      if (ref && ref !== primary && out.length < 2) out.push(ref);
    });
    return out;
  };
})();
