/*
 * Ctrl- mock-up core: SmartThings capability registry, tile model and tile markup.
 * Shared by dashboard.html and tiles.html. Plain script (no ES modules) so the
 * mock-ups also work when opened straight from disk via file://.
 *
 * Device state follows the SmartThings shape:
 *   device.components[componentId][capabilityId][attributeName] = {value, unit, timestamp}
 */
(function () {
  'use strict';
  const CD = (window.CD = window.CD || {});

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  CD.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

  const numFormats = {};
  function num(v, digits) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    const f = numFormats[digits] || (numFormats[digits] = new Intl.NumberFormat(undefined, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }));
    return f.format(v);
  }
  CD.num = num;

  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  CD.ago = function (ts) {
    if (!ts) return '';
    const s = (Date.now() - new Date(ts).getTime()) / 1000;
    if (s < 45) return 'just now';
    if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
    if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
    return rtf.format(-Math.round(s / 86400), 'day');
  };

  const title = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : s);
  const fixed = (digits, unit) => (v) => ({ value: num(v, digits), unit });
  const degrees = (v, a) => ({ value: num(v, Number.isInteger(v) ? 0 : 1), unit: '°' + ((a && a.unit) || 'C') });

  function hueName(deg) {
    const names = [[15, 'Red'], [40, 'Orange'], [68, 'Yellow'], [160, 'Green'], [195, 'Cyan'], [250, 'Blue'], [290, 'Purple'], [335, 'Pink'], [361, 'Red']];
    return names.find(([max]) => deg < max)[1];
  }
  // SmartThings colorControl hue/saturation are 0–100; CSS wants degrees.
  CD.stColor = (hue, sat) => `hsl(${Math.round(hue * 3.6)} ${sat == null ? 80 : sat}% 55%)`;

  /* Categories drive the default tile hue (values echo the old --*-hue tokens). */
  CD.categories = {
    light: { label: 'Lighting', hue: 46 },
    energy: { label: 'Energy', hue: 30 },
    climate: { label: 'Climate', hue: 12 },
    water: { label: 'Humidity & water', hue: 200 },
    air: { label: 'Air quality', hue: 85 },
    security: { label: 'Security', hue: 330 },
    presence: { label: 'Presence', hue: 265 },
    generic: { label: 'Other', hue: 210 },
    link: { label: 'Links', hue: 228 },
  };

  /* SmartThings device category → icon, used for switches and device lists. */
  CD.deviceIcons = {
    Light: 'lightbulb',
    SmartPlug: 'outlet',
    Television: 'tv',
    AirConditioner: 'heat_pump',
    SmartLock: 'lock',
    ContactSensor: 'door_front',
    MotionSensor: 'motion_sensor_active',
    SmokeDetector: 'detector_smoke',
    LeakSensor: 'water_drop',
    MultiFunctionalSensor: 'sensors',
    MobilePresence: 'smartphone',
    RemoteController: 'settings_remote',
    Blind: 'blinds',
    AirQualityDetector: 'air',
    Meter: 'electric_meter',
  };
  CD.deviceIcon = (dev) => (dev && (dev.icon || CD.deviceIcons[dev.category])) || 'devices';

  /*
   * Capability registry. Each entry:
   *   attr      primary attribute name
   *   category  string or fn(device) → key of CD.categories
   *   icon      fn(value, device) → Material Symbols name
   *   format    fn(value, attr) → {value, unit}   (numeric capabilities)
   *   text      fn(value) → display string        (enum capabilities)
   *   active    fn(value) → bool   tile is "on" (filled with its hue)
   *   warning   fn(value) → bool   shows a warning badge on any tile of the component
   *   alert     fn(value) → bool   tile turns red
   *   toggle    fn(value) → next value for a single tap
   *   control   kind of control in the details sheet
   *   samples   values shown in the tile gallery
   */
  const C = (CD.caps = {});
  C.switch = {
    label: 'Switch', attr: 'switch',
    category: (d) => (d && d.category === 'Light' ? 'light' : 'energy'),
    icon: (v, d) => (d && (d.icon || CD.deviceIcons[d.category])) || (v === 'on' ? 'toggle_on' : 'toggle_off'),
    text: (v) => (v === 'on' ? 'On' : 'Off'),
    active: (v) => v === 'on',
    toggle: (v) => (v === 'on' ? 'off' : 'on'),
    toggleLabel: 'turn on / off',
    control: 'toggle',
    samples: ['on', 'off'],
  };
  C.switchLevel = {
    label: 'Level', attr: 'level', unit: '%', category: 'light',
    icon: () => 'brightness_6', format: fixed(0, '%'), control: 'level', samples: [100, 35],
  };
  C.colorControl = {
    label: 'Color', attr: 'hue', category: 'light',
    icon: () => 'palette', format: (v) => ({ value: hueName(v * 3.6), unit: '' }),
    control: 'color', samples: [0, 33, 75],
  };
  C.colorTemperature = {
    label: 'Color temperature', attr: 'colorTemperature', unit: 'K', category: 'light',
    icon: () => 'wb_incandescent', format: fixed(0, 'K'), control: 'ct', samples: [2700, 6500],
  };
  C.powerMeter = {
    label: 'Power', attr: 'power', unit: 'W', category: 'energy',
    icon: () => 'bolt',
    format: (v) => (v >= 1000 ? { value: num(v / 1000, 2), unit: 'kW' } : { value: num(v, v > 0 && v < 10 ? 1 : 0), unit: 'W' }),
    samples: [0, 23, 1840],
  };
  C.energyMeter = {
    label: 'Energy', attr: 'energy', unit: 'kWh', category: 'energy',
    icon: () => 'electric_meter', format: fixed(1, 'kWh'), samples: [1.9, 412.6],
  };
  C.temperatureMeasurement = {
    label: 'Temperature', attr: 'temperature', unit: 'C', category: 'climate',
    icon: () => 'device_thermostat', format: (v, a) => ({ value: num(v, 1), unit: '°' + ((a && a.unit) || 'C') }),
    samples: [21.5, -12.3],
  };
  C.relativeHumidityMeasurement = {
    label: 'Humidity', attr: 'humidity', unit: '%', category: 'water',
    icon: () => 'humidity_percentage', format: fixed(0, '%'), samples: [45, 78],
  };
  C.carbonDioxideMeasurement = {
    label: 'CO₂', attr: 'carbonDioxide', unit: 'ppm', category: 'air',
    icon: () => 'co2', format: fixed(0, 'ppm'), warning: (v) => v > 1200, samples: [480, 1340],
  };
  C.airQualitySensor = {
    label: 'Air quality', attr: 'airQuality', unit: 'CAQI', category: 'air',
    icon: () => 'air', format: fixed(0, 'CAQI'), warning: (v) => v > 75, samples: [18, 90],
  };
  C.illuminanceMeasurement = {
    label: 'Illuminance', attr: 'illuminance', unit: 'lux', category: 'light',
    icon: () => 'light_mode', format: fixed(0, 'lx'), samples: [34, 12000],
  };
  C.contactSensor = {
    label: 'Contact', attr: 'contact', category: 'security',
    icon: (v, d) => (d && d.category === 'Window' ? 'window' : v === 'open' ? 'door_open' : 'door_front'),
    text: (v) => (v === 'open' ? 'Open' : 'Closed'),
    active: (v) => v === 'open', meta: true, samples: ['open', 'closed'],
  };
  C.motionSensor = {
    label: 'Motion', attr: 'motion', category: 'security',
    icon: (v) => (v === 'active' ? 'motion_sensor_active' : 'motion_sensor_idle'),
    text: (v) => (v === 'active' ? 'Motion' : 'Clear'),
    active: (v) => v === 'active', meta: true, samples: ['active', 'inactive'],
  };
  C.presenceSensor = {
    label: 'Presence', attr: 'presence', category: 'presence',
    icon: (v) => (v === 'present' ? 'person' : 'person_off'),
    text: (v) => (v === 'present' ? 'Home' : 'Away'),
    active: (v) => v === 'present', meta: true, samples: ['present', 'not present'],
  };
  C.lock = {
    label: 'Lock', attr: 'lock', category: 'security',
    icon: (v) => (v === 'locked' ? 'lock' : 'lock_open'),
    text: (v) => ({ locked: 'Locked', unlocked: 'Unlocked' })[v] || title(v),
    // Unlocked is the state that needs attention, so that is the "filled" one.
    active: (v) => v === 'unlocked',
    toggle: (v) => (v === 'locked' ? 'unlocked' : 'locked'),
    toggleLabel: 'lock / unlock',
    confirm: (next, d) => (next === 'unlocked' ? { title: `Unlock ${d.label}?`, text: 'The door will be unlocked right away.', ok: 'Unlock' } : null),
    control: 'lock', samples: ['locked', 'unlocked'],
  };
  C.battery = {
    label: 'Battery', attr: 'battery', unit: '%', category: 'generic',
    icon: (v) => (v >= 90 ? 'battery_full' : v >= 60 ? 'battery_5_bar' : v >= 35 ? 'battery_3_bar' : v >= 20 ? 'battery_1_bar' : 'battery_alert'),
    format: fixed(0, '%'), warning: (v) => v < 20, samples: [100, 62, 30, 8],
  };
  C.button = {
    label: 'Button', attr: 'button', category: 'generic',
    icon: (v) => (/up/.test(v) ? 'arrow_circle_up' : /down/.test(v) ? 'arrow_circle_down' : 'radio_button_checked'),
    text: (v) => title(String(v).replace(/_/g, ' ')),
    meta: true, samples: ['pushed', 'held', 'double', 'up_2x', 'down_hold'],
  };
  C.smokeDetector = {
    label: 'Smoke', attr: 'smoke', category: 'security',
    icon: () => 'detector_smoke',
    text: (v) => ({ clear: 'Clear', detected: 'Smoke!', tested: 'Tested' })[v] || title(v),
    alert: (v) => v === 'detected', samples: ['clear', 'detected'],
  };
  C.waterSensor = {
    label: 'Water leak', attr: 'water', category: 'water',
    icon: (v) => (v === 'wet' ? 'water_damage' : 'water_drop'),
    text: (v) => (v === 'wet' ? 'Leak!' : 'Dry'),
    alert: (v) => v === 'wet', samples: ['dry', 'wet'],
  };
  C.thermostatHeatingSetpoint = {
    label: 'Heating setpoint', attr: 'heatingSetpoint', unit: 'C', category: 'climate',
    icon: () => 'local_fire_department', format: degrees, control: 'setpoint', samples: [21, 18.5],
  };
  C.thermostatMode = {
    label: 'Thermostat mode', attr: 'thermostatMode', category: 'climate',
    icon: () => 'thermostat', text: title, active: (v) => v !== 'off',
    control: 'mode', options: ['heat', 'cool', 'auto', 'dry', 'off'], samples: ['heat', 'off'],
  };
  C.windowShade = {
    label: 'Shade', attr: 'windowShade', category: 'generic',
    icon: (v) => (v === 'closed' ? 'blinds_closed' : 'blinds'),
    text: (v) => ({ open: 'Open', closed: 'Closed', 'partially open': 'Partial', opening: 'Opening', closing: 'Closing' })[v] || title(v),
    active: (v) => v !== 'closed',
    toggle: (v) => (v === 'closed' ? 'open' : 'closed'),
    toggleLabel: 'open / close',
    control: 'shade', samples: ['open', 'partially open', 'closed'],
  };
  C.windowShadeLevel = {
    label: 'Shade level', attr: 'shadeLevel', unit: '%', category: 'generic',
    icon: () => 'roller_shades', format: fixed(0, '%'), control: 'level', samples: [100, 40],
  };

  /* ---------- state helpers ---------- */
  CD.capsOf = (dev, compId) => Object.keys((dev && dev.components[compId]) || {}).filter((c) => C[c]);
  CD.read = (dev, compId, capId) => {
    const st = dev && dev.components[compId] && dev.components[compId][capId];
    return st ? st[C[capId].attr] : undefined;
  };
  CD.format = (capId, a) => {
    const cap = C[capId];
    if (!a || a.value == null) return { value: '—', unit: '' };
    return cap.format ? cap.format(a.value, a) : { value: cap.text(a.value), unit: '' };
  };
  CD.catOf = (capId, dev) => {
    const c = C[capId] && C[capId].category;
    return typeof c === 'function' ? c(dev) : c || 'generic';
  };
  CD.hueOf = (capId, dev) => CD.categories[CD.catOf(capId, dev)].hue;
  CD.compLabel = (c) => (c === 'main' ? 'Main' : title(c.replace(/^(\D+)(\d+)$/, '$1 $2')));
  CD.defaultLabel = (dev, compId) => dev.label + (compId && compId !== 'main' ? ' · ' + CD.compLabel(compId) : '');

  const PRIMARY_ORDER = ['switch', 'lock', 'windowShade', 'smokeDetector', 'waterSensor', 'contactSensor', 'motionSensor',
    'presenceSensor', 'thermostatHeatingSetpoint', 'temperatureMeasurement', 'carbonDioxideMeasurement', 'airQualitySensor',
    'powerMeter', 'relativeHumidityMeasurement', 'button', 'battery'];
  const SECONDARY_DEFAULTS = {
    switch: ['switchLevel', 'powerMeter', 'colorControl'],
    lock: ['battery'],
    windowShade: ['windowShadeLevel'],
    thermostatHeatingSetpoint: ['temperatureMeasurement', 'thermostatMode'],
    temperatureMeasurement: ['relativeHumidityMeasurement'],
    carbonDioxideMeasurement: ['temperatureMeasurement', 'relativeHumidityMeasurement'],
    motionSensor: ['temperatureMeasurement'],
    powerMeter: ['energyMeter'],
  };
  CD.defaultPrimary = (dev, compId) => {
    const caps = CD.capsOf(dev, compId);
    return PRIMARY_ORDER.find((c) => caps.includes(c)) || caps[0];
  };
  CD.defaultSecondary = (dev, compId, primary) => {
    const caps = CD.capsOf(dev, compId);
    return (SECONDARY_DEFAULTS[primary] || []).filter((c) => caps.includes(c)).slice(0, 2);
  };

  /* ---------- tile model ---------- */
  function linkModel(tile, ctx) {
    const hue = tile.hue != null ? tile.hue : CD.categories.link.hue;
    const target = ctx.dashboards.find((d) => d.id === tile.target);
    const base = { link: true, hue, unit: '', meta: '', secondary: [], warnings: [], level: null };
    if (!target) return Object.assign(base, { icon: 'link_off', value: tile.label || 'Missing dashboard', label: 'Link target not found' });
    let on = 0, switches = 0, alerts = 0, warns = 0;
    const seen = new Set();
    for (const t of target.tiles) {
      const dev = t.type !== 'link' && ctx.devices[t.deviceId];
      if (!dev) continue;
      const comp = t.componentId || 'main';
      if (seen.has(dev.deviceId + '/' + comp)) continue;
      seen.add(dev.deviceId + '/' + comp);
      for (const c of CD.capsOf(dev, comp)) {
        const a = CD.read(dev, comp, c);
        const v = a && a.value;
        if (c === 'switch') { switches++; if (v === 'on') on++; }
        if (C[c].alert && C[c].alert(v)) alerts++;
        if (C[c].warning && C[c].warning(v)) warns++;
      }
    }
    const showSummary = tile.summary !== false;
    let label = 'Dashboard';
    if (showSummary) {
      if (alerts) label = `${alerts} alert${alerts > 1 ? 's' : ''}`;
      else if (on) label = `${on} on`;
      else if (switches) label = 'All off';
      else label = `${seen.size} device${seen.size === 1 ? '' : 's'}`;
    }
    return Object.assign(base, {
      icon: tile.icon || target.icon || 'grid_view',
      value: tile.label || target.name,
      label,
      alert: showSummary && alerts > 0,
      warnings: showSummary && warns ? [{ icon: 'warning', text: `${warns} warning${warns > 1 ? 's' : ''} on ${target.name}` }] : [],
    });
  }

  /* Everything a tile needs to render, derived from tile config + live device state. */
  CD.tileModel = function (tile, ctx) {
    if (tile.type === 'link') return linkModel(tile, ctx);
    const dev = ctx.devices[tile.deviceId];
    if (!dev) {
      return { icon: 'help', value: 'Missing', unit: '', label: tile.label || 'Device not found', meta: '', hue: 0, secondary: [], warnings: [], level: null };
    }
    const compId = tile.componentId || 'main';
    const caps = CD.capsOf(dev, compId);
    const primId = caps.includes(tile.primary) ? tile.primary : CD.defaultPrimary(dev, compId);
    const cap = C[primId];
    const a = CD.read(dev, compId, primId);
    const v = a && a.value;
    const f = CD.format(primId, a);
    const val = (c) => { const x = CD.read(dev, compId, c); return x && x.value; };

    const active = !!(cap.active && cap.active(v));
    const alert = caps.some((c) => C[c].alert && C[c].alert(val(c)));
    const warn = !!(cap.warning && cap.warning(v));
    const warnings = caps
      .filter((c) => c !== primId && C[c].warning && C[c].warning(val(c)))
      .map((c) => { const fx = CD.format(c, CD.read(dev, compId, c)); return { icon: c === 'battery' ? 'battery_alert' : 'warning', text: `${C[c].label} ${fx.value} ${fx.unit}`.trim() }; });

    let hue = tile.hue != null ? tile.hue : CD.hueOf(primId, dev);
    // Colour lights that are on take their actual colour.
    if (tile.hue == null && active && caps.includes('colorControl')) hue = Math.round(val('colorControl') * 3.6);

    const secondary = (tile.secondary || [])
      .filter((c) => c !== primId && caps.includes(c))
      .map((c) => {
        const x = CD.read(dev, compId, c);
        const fx = CD.format(c, x);
        const sw = c === 'colorControl' ? colorOf(dev, compId) : null;
        return { cap: c, icon: sw ? 'circle' : C[c].icon(x && x.value, dev), text: `${fx.value}${fx.unit ? ' ' + fx.unit : ''}`, swatch: sw };
      });

    let level = null;
    if ((primId === 'switch' && v === 'on') || primId === 'switchLevel') level = caps.includes('switchLevel') ? val('switchLevel') : null;
    if (primId === 'windowShade' || primId === 'windowShadeLevel') level = caps.includes('windowShadeLevel') ? val('windowShadeLevel') : null;

    return {
      icon: tile.icon || cap.icon(v, dev),
      value: f.value,
      unit: f.unit,
      label: tile.label || CD.defaultLabel(dev, compId),
      meta: cap.meta && a ? CD.ago(a.timestamp) : '',
      active, alert, warn, warnings,
      offline: dev.online === false,
      hue, secondary, level,
      swatch: primId === 'colorControl' ? colorOf(dev, compId) : null,
    };
  };

  function colorOf(dev, compId) {
    const st = dev.components[compId].colorControl;
    return st ? CD.stColor(st.hue.value, st.saturation && st.saturation.value) : null;
  }

  CD.tileClasses = (m) => ['tile', m.active && 'is-active', m.alert && 'is-alert', m.warn && 'is-warn', m.link && 'is-link', m.offline && 'offline']
    .filter(Boolean).join(' ');

  CD.tileInner = function (m) {
    const esc = CD.esc;
    const badges = [];
    if (m.offline) badges.push('<span class="ms badge" title="Offline">cloud_off</span>');
    if (m.warnings && m.warnings.length) {
      badges.push(`<span class="ms badge warn" title="${esc(m.warnings.map((w) => w.text).join('\n'))}">${esc(m.warnings[0].icon)}</span>`);
    }
    if (m.link) badges.push('<span class="ms badge">arrow_forward</span>');
    const sub = m.secondary.length
      ? `<div class="t-sub">${m.secondary.map((s) => `<span class="chip">${s.swatch ? `<span class="dot" style="background:${s.swatch}"></span>` : `<span class="ms">${esc(s.icon)}</span>`}${esc(s.text)}</span>`).join('')}</div>`
      : '';
    const level = m.level != null ? `<div class="t-level"><i style="width:${Math.max(0, Math.min(100, m.level))}%"></i></div>` : '';
    return `<div class="t-in">
        <div class="t-icon${m.swatch ? ' swatch' : ''}"${m.swatch ? ` style="--sw:${m.swatch}"` : ''}><span class="ms">${esc(m.icon)}</span></div>
        <div class="t-body">
          <div class="t-value">${esc(m.value)}${m.unit ? `<span class="t-unit">${esc(m.unit)}</span>` : ''}</div>
          ${m.meta ? `<div class="t-meta">${esc(m.meta)}</div>` : ''}
          <div class="t-label">${esc(m.label)}</div>
          ${sub}
        </div>
      </div>
      <div class="t-badges">${badges.join('')}<span class="spin" aria-hidden="true"></span></div>
      ${level}`;
  };

  /* ---------- theme (auto / light / dark), shared by all pages ---------- */
  const THEME_KEY = 'ctrldash-theme';
  let theme = 'auto';
  try { theme = localStorage.getItem(THEME_KEY) || 'auto'; } catch (e) { /* storage unavailable */ }
  CD.theme = {
    icons: { auto: 'brightness_auto', light: 'light_mode', dark: 'dark_mode' },
    get: () => theme,
    apply() {
      if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', theme);
    },
    cycle() {
      const order = ['auto', 'light', 'dark'];
      theme = order[(order.indexOf(theme) + 1) % order.length];
      try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* storage unavailable */ }
      this.apply();
      return theme;
    },
  };
  CD.theme.apply();
})();
