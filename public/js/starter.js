/*
 * Starter dashboards: drafts a set of dashboards from a location's rooms and devices.
 * Everything it creates is ordinary, editable dashboards.
 */
(function () {
  'use strict';
  var U = CD.u;
  var L = CD.layout;
  var S = CD.state;

  function has(dev, cap) { return !!CD.findRef(dev, cap, 'main'); }

  // What a device is, for placing it on dashboards.
  function kindOf(dev) {
    var cat = dev.category || '';
    var refs = CD.refsOf(dev);
    if (!refs.length || cat === 'Hub' || dev.type === 'HUB' || cat === 'MobilePresence' || cat === 'Camera') return null;
    // TV-integrated sensors, remotes and Edge "virtual device creator" helpers are noise on a dashboard.
    if (/^(LightSensor|SoundSensor|RemoteController|Button)$/.test(cat)) return null;
    if (refs.some(function (r) { return /^partyvoice23922\.create/.test(CD.splitRef(r).cap); })) return null;
    if (/^(vEdge|Alexa Multi|Z-Wave Device Multichannel [0-9]+$)/.test(dev.label) && !has(dev, 'temperatureMeasurement')) return null;
    if (has(dev, 'beachprepare14195.spotPrice')) return 'price';
    if (CD.presenceLike(dev) || (has(dev, 'presenceSensor'))) return 'presence';
    if (dev.type === 'VIRTUAL' && cat === 'Thermostat') return null; // e.g. a price mirrored into a thermostat
    if (has(dev, 'thermostatHeatingSetpoint')) return 'heating';
    if (has(dev, 'smokeDetector') || has(dev, 'waterSensor') || has(dev, 'carbonMonoxideDetector')) return 'safety';
    if (has(dev, 'lock')) return 'lock';
    if (/Refrigerator|Oven|Dishwasher|Washer|Dryer/.test(cat)) return 'appliance';
    if (/Television|NetworkAudio/.test(cat)) return 'media';
    if (/CurbPowerMeter|Meter/.test(cat)) return 'meter';
    if (has(dev, 'switch')) {
      if (dev.type === 'VIRTUAL') return 'virtual';
      if (cat === 'Light' || has(dev, 'switchLevel') || has(dev, 'colorTemperature')) return 'light';
      return 'plug';
    }
    if (has(dev, 'windowShade')) return 'shade';
    if (has(dev, 'contactSensor')) return 'door';
    if (has(dev, 'motionSensor')) return 'motion';
    if (has(dev, 'temperatureMeasurement') || has(dev, 'relativeHumidityMeasurement') || has(dev, 'carbonDioxideMeasurement')) return 'climate';
    return null;
  }

  var ROOM_ORDER = ['light', 'shade', 'heating', 'climate', 'plug', 'media', 'appliance', 'door', 'motion', 'lock', 'safety', 'virtual', 'presence'];

  function deviceTile(locId, dev, kind, opts) {
    var t = CD.edit.deviceTile(locId, dev);
    t.w = 1;
    t.h = 1;
    if (kind === 'heating') {
      t.primary = CD.findRef(dev, 'thermostatHeatingSetpoint', 'main');
      t.secondary = [CD.findRef(dev, 'temperatureMeasurement', 'main'), CD.findRef(dev, 'thermostatMode', 'main')].filter(Boolean);
      t.w = 2;
      t.tap = 'details';
    }
    if (kind === 'price') { t.w = 2; t.h = opts && opts.big ? 2 : 1; t.secondary = []; }
    if (kind === 'meter') {
      t.primary = CD.findRef(dev, 'powerMeter', 'main') || t.primary;
      t.secondary = [CD.findRef(dev, 'energyMeter', 'main')].filter(Boolean);
      t.w = 2;
      t.h = opts && opts.big ? 2 : 1;
    }
    if (kind === 'light') t.secondary = [CD.findRef(dev, 'switchLevel', CD.splitRef(t.primary).comp)].filter(Boolean);
    if (kind === 'plug' && opts && opts.energy) {
      t.primary = CD.findRef(dev, 'powerMeter', 'main') || t.primary;
      t.secondary = [CD.findRef(dev, 'switch', 'main')].filter(Boolean);
      t.tap = 'details';
    }
    if (kind === 'climate' && has(dev, 'relativeHumidityMeasurement') && has(dev, 'temperatureMeasurement')) {
      t.primary = CD.findRef(dev, 'temperatureMeasurement', 'main');
      t.secondary = [CD.findRef(dev, 'relativeHumidityMeasurement', 'main')];
    }
    if (kind === 'appliance' && dev.category === 'Refrigerator') {
      t.secondary = [CD.findRef(dev, 'temperatureMeasurement', 'freezer'), CD.findRef(dev, 'contactSensor', 'main')].filter(function (r) { return r && r !== t.primary; });
    }
    return t;
  }

  function pack(tiles, cols) {
    var placed = [];
    U.each(tiles, function (t) {
      var p = L.firstFree(placed, Math.min(t.w, cols), t.h, cols);
      t.x = p.x; t.y = p.y; t.w = p.w;
      t.id = U.uid('t');
      placed.push(L.rectOf(t));
    });
    return tiles;
  }

  // Starts a new row so sections don't interleave.
  function rowBreak(tiles) { tiles.push({ type: '_break' }); }
  function packSections(tiles, cols) {
    var out = [];
    var placed = [];
    var floor = 0;
    U.each(tiles, function (t) {
      if (t.type === '_break') {
        U.each(placed, function (r) { floor = Math.max(floor, r.y + r.h); });
        return;
      }
      var p = L.firstFree(placed.concat([{ x: 0, y: 0, w: cols, h: floor }]), Math.min(t.w, cols), t.h, cols);
      t.x = p.x; t.y = p.y; t.w = p.w;
      t.id = U.uid('t');
      placed.push(L.rectOf(t));
      out.push(t);
    });
    return out;
  }

  function uniqueName(name, taken) {
    var n = name;
    var i = 2;
    while (taken[n.toLowerCase()]) n = name + ' ' + i++;
    taken[n.toLowerCase()] = true;
    return n;
  }
  function uniqueId(base, taken) {
    var id = U.slug(base);
    var root = id;
    var i = 2;
    while (taken[id]) id = root + '-' + i++;
    taken[id] = true;
    return id;
  }

  function loadLocation(locId) {
    var loc = S.locations[locId];
    if (loc && loc.loaded) return Promise.resolve(loc);
    return U.api('GET', '/api/locations/' + encodeURIComponent(locId) + '/state?since=0').then(function (data) {
      var L0 = S.locations[locId] || (S.locations[locId] = { loaded: false, epoch: '', version: 0, devices: {} });
      CD.live.apply(L0, data);
      return L0;
    });
  }

  CD.screens = CD.screens || {};
  CD.screens.createStarter = function (locId) {
    return loadLocation(locId).then(function (loc) {
      var locName = (loc.info && loc.info.name) || 'Home';
      var multi = CD.app.locationsOfMe().length > 1;
      var suffix = multi ? ' · ' + locName : '';
      var takenIds = {};
      var takenNames = {};
      U.each(S.dashboards, function (d) { takenIds[d.id] = true; takenNames[d.name.toLowerCase()] = true; });

      var devs = U.values(loc.devices).sort(function (a, b) { return a.label < b.label ? -1 : 1; });
      var byKind = {};
      var byRoom = {};
      U.each(devs, function (dev) {
        var kind = kindOf(dev);
        if (!kind) return;
        (byKind[kind] = byKind[kind] || []).push(dev);
        if (kind !== 'presence' && kind !== 'price' && kind !== 'virtual') {
          var room = dev.room || 'Other';
          (byRoom[room] = byRoom[room] || []).push({ dev: dev, kind: kind });
        }
      });
      var list = function (k) { return byKind[k] || []; };
      var overviewId = uniqueId(locName, takenIds);
      var dashboards = [];
      var links = [];

      function make(name, icon, columns, tiles, extra) {
        var d = U.extend({ id: uniqueId(name, takenIds), name: uniqueName(name, takenNames), icon: icon, columns: columns, fit: false, tiles: tiles }, extra);
        dashboards.push(d);
        return d;
      }
      function backLink() { return { type: 'link', target: overviewId, w: 1, h: 1, label: locName, summary: false, icon: 'arrow_back' }; }

      // Rooms with enough to control get their own dashboard.
      var rooms = Object.keys(byRoom).filter(function (r) { return byRoom[r].length >= 2 && r !== 'Other'; }).sort();
      U.each(rooms, function (room) {
        var items = byRoom[room].sort(function (a, b) { return ROOM_ORDER.indexOf(a.kind) - ROOM_ORDER.indexOf(b.kind); });
        var tiles = [backLink()].concat(items.map(function (x) { return deviceTile(locId, x.dev, x.kind); }));
        var icon = /sauna/i.test(room) ? 'sauna' : /keitti|kitchen/i.test(room) ? 'kitchen' : /makuu|bed/i.test(room) ? 'bed' : /pesu|kylpy|bath/i.test(room) ? 'bathtub' :
          /olohuone|tupa|living/i.test(room) ? 'weekend' : /piha|ulko|yard|outdoor|terass/i.test(room) ? 'yard' : /varasto|storage|garage/i.test(room) ? 'garage' :
          /eteinen|hall/i.test(room) ? 'door_front' : /työ|office/i.test(room) ? 'computer' : 'meeting_room';
        var d = make(room + (S.dashboards.some(function (x) { return x.name === room; }) ? suffix : ''), icon, 6, pack(tiles, 6));
        links.push({ type: 'link', target: d.id, w: 2, h: 1 });
      });

      if (list('light').length >= 3) {
        var lights = make('Lights' + suffix, 'lightbulb', 6, pack([backLink()].concat(list('light').map(function (dev) { return deviceTile(locId, dev, 'light'); })), 6));
        links.unshift({ type: 'link', target: lights.id, w: 2, h: 1 });
      }
      if (list('heating').length >= 2) {
        var heat = [backLink()];
        U.each(list('price'), function (dev) { heat.push(deviceTile(locId, dev, 'price')); });
        heat.push({ type: 'weather', locationId: locId, w: 2, h: 1 });
        U.each(list('heating'), function (dev) { heat.push(deviceTile(locId, dev, 'heating')); });
        var h = make('Heating' + suffix, 'thermostat', 6, pack(heat, 6));
        links.unshift({ type: 'link', target: h.id, w: 2, h: 1 });
      }
      var plugsWithPower = list('plug').concat(list('light')).filter(function (d) { return has(d, 'powerMeter'); });
      if (list('meter').length + list('price').length + plugsWithPower.length >= 2) {
        var en = [backLink()];
        U.each(list('price'), function (dev) { en.push(deviceTile(locId, dev, 'price', { big: true })); });
        U.each(list('meter'), function (dev) { en.push(deviceTile(locId, dev, 'meter', { big: true })); });
        U.each(plugsWithPower, function (dev) { en.push(deviceTile(locId, dev, 'plug', { energy: true })); });
        var e = make('Energy' + suffix, 'bolt', 6, pack(en, 6));
        links.unshift({ type: 'link', target: e.id, w: 2, h: 1 });
      }

      // Overview: what you check when you walk in, and what you do when you leave.
      var ov = [{ type: 'clock', w: 2, h: 1 }, { type: 'weather', locationId: locId, w: 2, h: 1 }];
      if (loc.modes && loc.modes.length) ov.push({ type: 'mode', locationId: locId, w: 1, h: 1 });
      U.each(loc.scenes || [], function (s) { ov.push({ type: 'scene', locationId: locId, sceneId: s.sceneId, w: 1, h: 1 }); });
      rowBreak(ov);
      U.each(list('presence'), function (dev) { ov.push(deviceTile(locId, dev, 'presence')); });
      U.each(list('virtual'), function (dev) { ov.push(deviceTile(locId, dev, 'virtual')); });
      rowBreak(ov);
      U.each(list('price'), function (dev) { ov.push(deviceTile(locId, dev, 'price')); });
      U.each(list('meter'), function (dev) { ov.push(deviceTile(locId, dev, 'meter')); });
      U.each(list('safety'), function (dev) { ov.push(deviceTile(locId, dev, 'safety')); });
      U.each(list('lock'), function (dev) { ov.push(deviceTile(locId, dev, 'lock')); });
      U.each(list('door').filter(function (d) { return /ovi|door|ikkun|window/i.test(d.label); }), function (dev) { ov.push(deviceTile(locId, dev, 'door')); });
      rowBreak(ov);
      U.each(links, function (l) { ov.push(l); });
      var overview = { id: overviewId, name: uniqueName(locName, takenNames), icon: /mökki|cottage/i.test(locName) ? 'cottage' : 'home', columns: 8, fit: false, tiles: packSections(ov, 8) };

      // Phone: scenes, presence and the most used links in 4 columns.
      var phone = [];
      U.each(loc.scenes || [], function (s) { phone.push({ type: 'scene', locationId: locId, sceneId: s.sceneId, w: 1, h: 1 }); });
      if (loc.modes && loc.modes.length) phone.push({ type: 'mode', locationId: locId, w: 1, h: 1 });
      U.each(list('presence'), function (dev) { phone.push(deviceTile(locId, dev, 'presence')); });
      U.each(list('price'), function (dev) { phone.push(deviceTile(locId, dev, 'price')); });
      U.each(links.slice(0, 4), function (l) { phone.push(U.extend({}, l)); });
      phone.push({ type: 'link', target: overviewId, w: 2, h: 1 });
      var quick = make('Phone' + suffix, 'mobile', 4, pack(phone, 4));
      overview.tiles = overview.tiles.concat(pack([{ type: 'link', target: quick.id, w: 2, h: 1 }], 8).map(function (t) {
        var r = L.firstFree(overview.tiles.map(L.rectOf), t.w, t.h, 8);
        t.x = r.x; t.y = r.y;
        return t;
      }));

      var all = [overview].concat(dashboards);
      return Promise.all(all.map(function (d) { return U.api('PUT', '/api/dashboards/' + encodeURIComponent(d.id), d); })).then(function (saved) {
        U.each(saved, function (d) { S.dashboards.push(d); });
        return saved.map(function (d) { return d.id; });
      });
    });
  };

  CD.starterKindOf = kindOf;
})();
