/*
 * Ctrl- mock-up data: devices in SmartThings shape, plus four sample dashboards.
 * The first few devices are modelled on the real ones from the original grid.html
 * config (living room lights, kitchen LEDs, living room dimmer, Sam's presence).
 */
(function () {
  'use strict';
  const CD = (window.CD = window.CD || {});

  const now = Date.now();
  const at = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  // One capability's attribute: A('switch', 'on') → { switch: {value:'on', timestamp} }
  const A = (attr, value, unit, minAgo = 3) => ({ [attr]: Object.assign({ value, timestamp: at(minAgo) }, unit ? { unit } : {}) });

  const devices = [
    { deviceId: 'living-room-lights', label: 'Living room lights', model: 'Fibaro Dimmer 2', room: 'Living room', category: 'Light', watts: 38,
      components: { main: { switch: A('switch', 'on', null, 52), switchLevel: A('level', 60, '%', 52), powerMeter: A('power', 23, 'W'), energyMeter: A('energy', 1.9, 'kWh', 40) } } },
    { deviceId: 'kitchen-leds', label: 'Kitchen LEDs', model: 'Fibaro RGBW 2', room: 'Kitchen', category: 'Light', watts: 9,
      components: { main: { switch: A('switch', 'on', null, 80), switchLevel: A('level', 100, '%', 80), colorControl: Object.assign(A('hue', 75), A('saturation', 65)), powerMeter: A('power', 9, 'W') } } },
    { deviceId: 'bedroom-lamp', label: 'Bedroom lamp', model: 'IKEA Trådfri bulb', room: 'Bedroom', category: 'Light', watts: 8,
      components: { main: { switch: A('switch', 'off', null, 600), switchLevel: A('level', 40, '%', 600), colorTemperature: A('colorTemperature', 2700, 'K', 600) } } },
    { deviceId: 'sam-home', label: 'Sam at home', model: 'Mobile presence', room: 'Home', category: 'MobilePresence',
      components: { main: { presenceSensor: A('presence', 'present', null, 95) } } },
    { deviceId: 'front-door-lock', label: 'Front door lock', model: 'Yale Doorman L3', room: 'Hallway', category: 'SmartLock',
      components: { main: { lock: A('lock', 'locked', null, 120), battery: A('battery', 64, '%', 120) } } },
    { deviceId: 'front-door', label: 'Front door', model: 'Aqara door sensor', room: 'Hallway', category: 'ContactSensor',
      components: { main: { contactSensor: A('contact', 'closed', null, 35), battery: A('battery', 88, '%', 35) } } },
    { deviceId: 'outdoor-temperature', label: 'Outdoor temperature', model: 'Aqara climate sensor', room: 'Outdoors', category: 'MultiFunctionalSensor',
      components: { main: { temperatureMeasurement: A('temperature', 3.4, 'C'), relativeHumidityMeasurement: A('humidity', 87, '%'), battery: A('battery', 70, '%') } } },
    { deviceId: 'smoke-alarm', label: 'Smoke alarm', model: 'Netatmo smoke alarm', room: 'Hallway', category: 'SmokeDetector',
      components: { main: { smokeDetector: A('smoke', 'clear', null, 2000), battery: A('battery', 92, '%', 2000) } } },
    { deviceId: 'hallway-motion', label: 'Hallway motion sensor', model: 'Philips Hue motion', room: 'Hallway', category: 'MotionSensor',
      components: { main: { motionSensor: A('motion', 'inactive', null, 12), temperatureMeasurement: A('temperature', 20.8, 'C'), illuminanceMeasurement: A('illuminance', 34, 'lux'), battery: A('battery', 71, '%') } } },
    { deviceId: 'bathroom-air', label: 'Bathroom air', model: 'Aqara climate sensor', room: 'Bathroom', category: 'MultiFunctionalSensor',
      components: { main: { relativeHumidityMeasurement: A('humidity', 64, '%'), temperatureMeasurement: A('temperature', 23.4, 'C'), battery: A('battery', 45, '%') } } },
    { deviceId: 'heat-pump', label: 'Heat pump', model: 'Mitsubishi MSZ-LN', room: 'Living room', category: 'AirConditioner',
      components: { main: { switch: A('switch', 'on', null, 300), thermostatMode: A('thermostatMode', 'heat', null, 300), thermostatHeatingSetpoint: A('heatingSetpoint', 21, 'C', 300), temperatureMeasurement: A('temperature', 20.6, 'C') } } },
    { deviceId: 'power-consumption', label: 'Power consumption', model: 'P1 energy meter', room: 'Home', category: 'Meter',
      components: { main: { powerMeter: A('power', 1840, 'W', 1), energyMeter: A('energy', 12.6, 'kWh', 1) } } },
    { deviceId: 'washing-machine', label: 'Washing machine', model: 'Shelly Plug S', room: 'Utility room', category: 'SmartPlug', icon: 'local_laundry_service', watts: 412,
      components: { main: { switch: A('switch', 'on', null, 48), powerMeter: A('power', 412, 'W', 1), energyMeter: A('energy', 0.8, 'kWh', 10) } } },
    { deviceId: 'dimmer', label: 'Living room dimmer', model: 'IKEA Remote Control', room: 'Living room', category: 'RemoteController',
      components: {
        main: { button: A('button', 'pushed', null, 25), battery: A('battery', 16, '%', 25) },
        button1: { button: A('button', 'pushed', null, 25) },
        button2: { button: A('button', 'held', null, 310) },
        button3: { button: A('button', 'pushed', null, 1500) },
        button4: { button: A('button', 'pushed', null, 4100) },
      } },
    { deviceId: 'bedroom-blind', label: 'Bedroom blind', model: 'IKEA Fyrtur', room: 'Bedroom', category: 'Blind',
      components: { main: { windowShade: A('windowShade', 'closed', null, 700), windowShadeLevel: A('shadeLevel', 0, '%', 700), battery: A('battery', 58, '%') } } },
    { deviceId: 'living-room-air', label: 'Living room air quality', model: 'Netatmo indoor module', room: 'Living room', category: 'AirQualityDetector',
      components: { main: { carbonDioxideMeasurement: A('carbonDioxide', 1340, 'ppm'), temperatureMeasurement: A('temperature', 21.9, 'C'), relativeHumidityMeasurement: A('humidity', 38, '%') } } },
    { deviceId: 'coffee-maker', label: 'Coffee maker', model: 'Shelly Plug S', room: 'Kitchen', category: 'SmartPlug', icon: 'local_cafe', watts: 1100,
      components: { main: { switch: A('switch', 'off', null, 400), powerMeter: A('power', 0, 'W', 400), energyMeter: A('energy', 0.3, 'kWh', 400) } } },
    { deviceId: 'dishwasher', label: 'Dishwasher', model: 'Shelly Plug S', room: 'Kitchen', category: 'SmartPlug', watts: 1950,
      components: { main: { switch: A('switch', 'on', null, 70), powerMeter: A('power', 1950, 'W', 1), energyMeter: A('energy', 1.1, 'kWh', 10) } } },
    { deviceId: 'fridge', label: 'Fridge', model: 'Aqara temperature sensor', room: 'Kitchen', category: 'MultiFunctionalSensor', icon: 'kitchen', online: false,
      components: { main: { temperatureMeasurement: A('temperature', 4.2, 'C', 310), battery: A('battery', 9, '%', 310) } } },
    { deviceId: 'water-leak', label: 'Water leak (sink)', model: 'Aqara leak sensor', room: 'Kitchen', category: 'LeakSensor',
      components: { main: { waterSensor: A('water', 'dry', null, 5000), battery: A('battery', 55, '%', 5000) } } },
    { deviceId: 'living-room-tv', label: 'Living room TV', model: 'Shelly Plug S', room: 'Living room', category: 'Television', watts: 86,
      components: { main: { switch: A('switch', 'on', null, 30), powerMeter: A('power', 86, 'W', 1) } } },
  ];
  CD.mockDevices = Object.fromEntries(devices.map((d) => [d.deviceId, d]));

  // Tile helpers: D = device tile, L = link tile. Positions are grid cells (x, y, w, h).
  const D = (deviceId, x, y, w, h, primary, secondary, extra) =>
    Object.assign({ type: 'device', deviceId, componentId: 'main', x, y, w, h, primary, secondary: secondary || [] }, extra);
  const L = (target, x, y, w, h, extra) => Object.assign({ type: 'link', target, x, y, w, h }, extra);
  const dash = (id, name, icon, columns, fit, tiles) =>
    ({ id, name, icon, columns, fit, tiles: tiles.map((t, i) => Object.assign({ id: `${id}-${i + 1}` }, t)) });

  CD.mockDashboards = [
    dash('home', 'Home', 'home', 8, false, [
      D('sam-home', 0, 0, 1, 1, 'presenceSensor'),
      D('front-door-lock', 1, 0, 1, 1, 'lock', ['battery']),
      D('front-door', 2, 0, 1, 1, 'contactSensor'),
      D('outdoor-temperature', 3, 0, 2, 1, 'temperatureMeasurement', ['relativeHumidityMeasurement']),
      D('smoke-alarm', 5, 0, 1, 1, 'smokeDetector'),
      L('living', 6, 0, 2, 1),
      D('living-room-lights', 0, 1, 2, 2, 'switch', ['switchLevel', 'powerMeter']),
      D('kitchen-leds', 2, 1, 1, 1, 'switch', ['switchLevel', 'colorControl']),
      D('bedroom-lamp', 3, 1, 1, 1, 'switch', ['switchLevel']),
      D('heat-pump', 4, 1, 2, 2, 'thermostatHeatingSetpoint', ['temperatureMeasurement', 'thermostatMode']),
      L('kitchen', 6, 1, 2, 1),
      D('hallway-motion', 2, 2, 1, 1, 'motionSensor'),
      D('bathroom-air', 3, 2, 1, 1, 'relativeHumidityMeasurement', ['temperatureMeasurement'], { label: 'Bathroom' }),
      L('energy', 6, 2, 2, 1),
      D('power-consumption', 0, 3, 2, 1, 'powerMeter', ['energyMeter']),
      D('washing-machine', 2, 3, 1, 1, 'powerMeter', ['switch'], { tap: 'details' }),
      D('dimmer', 3, 3, 1, 1, 'button'),
      D('bedroom-blind', 4, 3, 1, 1, 'windowShade', ['windowShadeLevel']),
      D('living-room-air', 5, 3, 1, 1, 'carbonDioxideMeasurement', ['temperatureMeasurement']),
      D('living-room-tv', 6, 3, 1, 1, 'switch', ['powerMeter']),
      D('water-leak', 7, 3, 1, 1, 'waterSensor'),
    ]),
    dash('living', 'Living room', 'weekend', 6, true, [
      D('living-room-lights', 0, 0, 2, 2, 'switch', ['switchLevel', 'powerMeter']),
      D('living-room-air', 2, 0, 1, 1, 'temperatureMeasurement', ['relativeHumidityMeasurement'], { label: 'Temperature' }),
      D('living-room-air', 3, 0, 1, 1, 'carbonDioxideMeasurement', [], { label: 'Air quality' }),
      D('living-room-tv', 4, 0, 1, 1, 'switch', ['powerMeter']),
      L('home', 5, 0, 1, 1, { label: 'Home', summary: false }),
      D('dimmer', 2, 1, 1, 1, 'button', [], { componentId: 'button1' }),
      D('dimmer', 3, 1, 1, 1, 'button', [], { componentId: 'button2' }),
      D('dimmer', 4, 1, 1, 1, 'button', [], { componentId: 'button3' }),
      D('dimmer', 5, 1, 1, 1, 'battery', [], { label: 'Dimmer battery' }),
      D('heat-pump', 0, 2, 2, 1, 'thermostatHeatingSetpoint', ['temperatureMeasurement', 'thermostatMode']),
      D('sam-home', 2, 2, 1, 1, 'presenceSensor'),
    ]),
    dash('kitchen', 'Kitchen', 'kitchen', 6, false, [
      D('kitchen-leds', 0, 0, 2, 1, 'switch', ['switchLevel', 'colorControl', 'powerMeter']),
      D('coffee-maker', 2, 0, 1, 1, 'switch', ['powerMeter']),
      D('dishwasher', 3, 0, 1, 1, 'powerMeter', ['energyMeter'], { tap: 'details' }),
      D('fridge', 4, 0, 1, 1, 'temperatureMeasurement', ['battery']),
      L('home', 5, 0, 1, 1, { label: 'Home', summary: false }),
      D('water-leak', 0, 1, 1, 1, 'waterSensor', ['battery']),
      L('energy', 1, 1, 2, 1),
    ]),
    dash('energy', 'Energy', 'bolt', 6, false, [
      D('power-consumption', 0, 0, 2, 2, 'powerMeter', ['energyMeter'], { label: 'Whole house' }),
      D('washing-machine', 2, 0, 1, 1, 'powerMeter', ['energyMeter'], { tap: 'details' }),
      D('dishwasher', 3, 0, 1, 1, 'powerMeter', ['energyMeter'], { tap: 'details' }),
      D('living-room-lights', 4, 0, 1, 1, 'powerMeter', ['energyMeter'], { tap: 'details' }),
      L('home', 5, 0, 1, 1, { label: 'Home', summary: false }),
      D('kitchen-leds', 2, 1, 1, 1, 'powerMeter', [], { tap: 'details' }),
      D('coffee-maker', 3, 1, 1, 1, 'powerMeter', ['switch']),
      D('living-room-tv', 4, 1, 1, 1, 'powerMeter', ['switch'], { tap: 'toggle' }),
    ]),
  ];
})();
