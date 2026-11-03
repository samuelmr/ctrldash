/*
 * Tile types. Each type turns a tile config + live context into a "model" and HTML.
 *
 * ctx (see app.js): device(locationId, deviceId), location(locationId), dashboards,
 *                   widget(key) → { data, error, loading }, defaultCoords(locationId)
 *
 * A model has: icon, value, unit, label, meta, sub[], active, alert, warn, warnings[],
 * offline, hue, level, link, swatch, body (custom inner HTML), cls.
 */
(function () {
  'use strict';
  var U = CD.u;
  var T = CD.tileTypes = {};

  function base(extra) {
    return U.extend({ icon: 'help', value: '', unit: '', label: '', meta: '', sub: [], warnings: [], hue: 210, level: null }, extra);
  }

  // ---------------------------------------------------------------- device
  CD.defaultLabel = function (dev, ref) {
    var comp = CD.splitRef(ref).comp;
    return dev.label + (comp && comp !== 'main' ? ' · ' + CD.compLabel(dev, comp) : '');
  };

  CD.primaryRef = function (tile, dev) {
    var refs = CD.refsOf(dev);
    return refs.indexOf(tile.primary) >= 0 ? tile.primary : CD.defaultPrimary(dev);
  };

  T.device = {
    name: 'Device', icon: 'devices', size: [1, 1],
    model: function (tile, ctx) {
      var dev = ctx.device(tile.locationId, tile.deviceId);
      if (!dev) {
        var loc = ctx.location(tile.locationId);
        var name = tile.label || tile.deviceLabel;
        if (!loc || !loc.loaded) return base({ icon: 'hourglass_empty', value: '…', label: name || 'Loading', loading: true });
        return base({ icon: 'help', value: name || 'Missing', label: loc.error ? 'Location not connected' : 'Device not found', hue: 0, cls: 'missing' });
      }
      var refs = CD.refsOf(dev);
      var prim = CD.primaryRef(tile, dev);
      if (!prim) return base({ icon: CD.deviceIcon(dev), value: '—', label: tile.label || dev.label, offline: !dev.online });
      var entry = CD.entryOf(dev, prim);
      var a = CD.read(dev, prim);
      var v = a && a.value;
      var comp = CD.compOf(dev, prim);
      var capId = CD.splitRef(prim).cap;
      var f = CD.formatRef(dev, prim);

      var alert = false;
      var warnings = [];
      U.each(refs, function (ref) {
        var e = CD.entryOf(dev, ref);
        var x = CD.read(dev, ref);
        var val = x && x.value;
        if (e.alert && e.alert(val)) alert = true;
        if (ref !== prim && e.warning && e.warning(val)) {
          var fx = CD.formatRef(dev, ref);
          warnings.push({ icon: CD.splitRef(ref).cap === 'battery' ? 'battery_alert' : 'warning', text: e.label + ' ' + fx.value + ' ' + fx.unit });
        }
      });
      // A stale state of an offline device must not look live.
      var active = dev.online && !!(entry.active && entry.active(v, dev));

      var hue = tile.hue;
      if (hue === undefined || hue === null) {
        hue = entry.hue ? entry.hue(comp) : null;
        if (hue === null || hue === undefined) hue = CD.categories[CD.catOf(entry, dev)].hue;
        var colorRef = CD.findRef(dev, 'colorControl', CD.splitRef(prim).comp);
        if (active && colorRef) {
          var c = CD.read(dev, colorRef);
          if (c && typeof c.value === 'number') hue = Math.round(c.value * 3.6);
        }
      }

      var sub = [];
      U.each(tile.secondary || [], function (ref) {
        if (ref === prim || refs.indexOf(ref) < 0) return;
        var e = CD.entryOf(dev, ref);
        var x = CD.read(dev, ref);
        var fx = CD.formatRef(dev, ref);
        var item = { icon: e.icon(x && x.value, dev), text: fx.value + (fx.unit ? ' ' + fx.unit : '') };
        if (CD.splitRef(ref).cap === 'colorControl') {
          var cc = CD.compOf(dev, ref).colorControl;
          item.swatch = CD.stColor(cc.hue && cc.hue.value, cc.saturation && cc.saturation.value);
        }
        sub.push(item);
      });

      var level = null;
      var levelRef = null;
      if ((capId === 'switch' && v === 'on') || capId === 'switchLevel') levelRef = CD.findRef(dev, 'switchLevel', CD.splitRef(prim).comp);
      if (capId === 'windowShade' || capId === 'windowShadeLevel') levelRef = CD.findRef(dev, 'windowShadeLevel', CD.splitRef(prim).comp);
      if (levelRef) {
        var lv = CD.read(dev, levelRef);
        if (lv && typeof lv.value === 'number') level = lv.value;
      }

      var meta = '';
      if (entry.meta === true && a) meta = U.ago(a.timestamp);
      else if (typeof entry.meta === 'function') meta = entry.meta(a, comp, capId);

      var swatch = null;
      if (capId === 'colorControl' && comp.colorControl) swatch = CD.stColor(comp.colorControl.hue && comp.colorControl.hue.value, comp.colorControl.saturation && comp.colorControl.saturation.value);

      return base({
        icon: tile.icon || entry.icon(v, dev),
        value: f.value, unit: f.unit,
        label: tile.label || CD.defaultLabel(dev, prim),
        meta: meta, active: active, alert: alert, warn: !!(entry.warning && entry.warning(v)), warnings: warnings,
        offline: !dev.online, hue: hue, sub: sub, level: level, swatch: swatch
      });
    }
  };

  // ---------------------------------------------------------------- link
  T.link = {
    name: 'Link to dashboard', icon: 'link', size: [2, 1],
    model: function (tile, ctx) {
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : CD.categories.link.hue;
      var target = U.find(ctx.dashboards, function (d) { return d.id === tile.target; });
      if (!target) return base({ link: true, hue: hue, icon: 'link_off', value: tile.label || 'Missing dashboard', label: 'Link target not found' });
      var on = 0, switches = 0, alerts = 0, warns = 0, seen = {}, count = 0;
      U.each(target.tiles, function (t) {
        if (t.type !== 'device') return;
        var dev = ctx.device(t.locationId, t.deviceId);
        if (!dev || seen[dev.deviceId]) return;
        seen[dev.deviceId] = true;
        count++;
        U.each(CD.refsOf(dev), function (ref) {
          var e = CD.entryOf(dev, ref);
          var x = CD.read(dev, ref);
          var v = x && x.value;
          if (CD.splitRef(ref).cap === 'switch' && !CD.presenceLike(dev) && !CD.findRef(dev, 'thermostatHeatingSetpoint', 'main')) { switches++; if (v === 'on') on++; }
          if (e.alert && e.alert(v)) alerts++;
          if (e.warning && e.warning(v)) warns++;
        });
      });
      var show = tile.summary !== false;
      var label = '';
      if (show) {
        if (alerts) label = alerts + (alerts > 1 ? ' alerts' : ' alert');
        else if (on) label = on + ' on';
        else if (switches) label = 'All off';
        else if (count) label = count + (count === 1 ? ' device' : ' devices');
      }
      return base({
        link: true, hue: hue, icon: tile.icon || target.icon || 'grid_view', value: tile.label || target.name, label: label,
        alert: show && alerts > 0,
        warnings: show && warns ? [{ icon: 'warning', text: warns + (warns > 1 ? ' warnings' : ' warning') + ' on ' + target.name }] : []
      });
    }
  };

  // ---------------------------------------------------------------- clock
  var LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  T.clock = {
    name: 'Clock', icon: 'schedule', size: [2, 1],
    model: function (tile) {
      var d = new Date();
      return base({
        hue: tile.hue !== undefined && tile.hue !== null ? tile.hue : 210, cls: 'w-clock',
        body: '<div class="w-center"><div class="w-time">' + U.time(d) + '</div><div class="w-date">' +
          LONG_DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + LONG_MONTHS[d.getMonth()] + '</div></div>',
        value: U.time(d), label: U.dateShort(d)
      });
    }
  };

  // ---------------------------------------------------------------- text
  T.text = {
    name: 'Heading or note', icon: 'title', size: [2, 1],
    model: function (tile) {
      return base({
        cls: 'w-text' + (tile.style === 'note' ? ' w-note' : ''), hue: tile.hue !== undefined && tile.hue !== null ? tile.hue : 210,
        body: '<div class="w-textbody">' + U.esc(tile.text || 'Heading') + '</div>', value: tile.text || ''
      });
    }
  };

  // ---------------------------------------------------------------- weather
  CD.weatherCode = function (code, isDay) {
    var day = isDay !== false;
    if (code === 0) return { icon: day ? 'sunny' : 'bedtime', text: 'Clear' };
    if (code === 1 || code === 2) return { icon: day ? 'partly_cloudy_day' : 'partly_cloudy_night', text: code === 1 ? 'Mostly clear' : 'Partly cloudy' };
    if (code === 3) return { icon: 'cloud', text: 'Overcast' };
    if (code === 45 || code === 48) return { icon: 'foggy', text: 'Fog' };
    if (code >= 51 && code <= 57) return { icon: 'rainy', text: 'Drizzle' };
    if (code >= 61 && code <= 67) return { icon: 'rainy', text: code >= 65 ? 'Heavy rain' : 'Rain' };
    if (code >= 71 && code <= 77) return { icon: 'weather_snowy', text: 'Snow' };
    if (code >= 80 && code <= 82) return { icon: 'rainy', text: 'Showers' };
    if (code === 85 || code === 86) return { icon: 'weather_snowy', text: 'Snow showers' };
    if (code >= 95) return { icon: 'thunderstorm', text: 'Thunderstorm' };
    return { icon: 'cloud', text: '' };
  };
  function temp(v) { return U.num(Math.round(v), 0) + '°'; }

  T.weather = {
    name: 'Weather', icon: 'partly_cloudy_day', size: [2, 1], refreshMs: 10 * 60e3,
    coords: function (tile, ctx) {
      if (typeof tile.lat === 'number' && typeof tile.lon === 'number') return { lat: tile.lat, lon: tile.lon };
      return ctx.defaultCoords(tile.locationId);
    },
    key: function (tile, ctx) {
      var c = T.weather.coords(tile, ctx);
      return c ? 'weather:' + c.lat.toFixed(2) + ',' + c.lon.toFixed(2) : null;
    },
    fetch: function (tile, ctx) {
      var c = T.weather.coords(tile, ctx);
      return U.api('GET', '/api/widgets/weather?' + U.query({ lat: c.lat.toFixed(3), lon: c.lon.toFixed(3) }));
    },
    model: function (tile, ctx, cells) {
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : 200;
      var key = T.weather.key(tile, ctx);
      if (!key) return base({ icon: 'location_off', value: 'Weather', label: 'Choose a location in the tile settings', hue: hue });
      var w = ctx.widget(key);
      if (!w || !w.data) return base({ icon: 'partly_cloudy_day', value: w && w.error ? 'Weather' : '…', label: w && w.error ? w.error : (tile.label || 'Loading weather'), hue: hue });
      var d = w.data;
      var now = CD.weatherCode(d.current.code, d.current.isDay);
      var html = '<div class="w-now">' + U.icon(now.icon, 'w-big') + '<div class="w-nowtext">' +
        '<div class="t-value">' + temp(d.current.temperature) + '</div>' +
        '<div class="t-label">' + U.esc(tile.label || now.text) + '</div>' +
        '<div class="t-meta">Feels ' + temp(d.current.feelsLike) + ' · ' + U.num(d.current.wind, 0) + ' m/s</div></div></div>';
      // 2×1: +1/+3/+5 h; 3 rows or taller: also the next hours one by one. 2 rows: days instead.
      var hours = cells.h === 1 ? Math.min(8, (cells.w - 1) * 3) : (cells.w >= 2 && cells.h >= 3 ? Math.min(8, cells.w * 3) : 0);
      var step = cells.h === 1 && cells.w === 2 ? 2 : 1;
      if (hours > 0) {
        html += '<div class="w-row w-hours">';
        for (var i = 0; i < hours; i++) {
          var hr = d.hourly[i * step];
          if (!hr) break;
          var hc = CD.weatherCode(hr.code, hr.isDay);
          html += '<div class="w-cell"><div class="w-small">' + U.esc(hr.time.slice(11, 13)) + '</div>' + U.icon(hc.icon) + '<div>' + temp(hr.temperature) + '</div></div>';
        }
        html += '</div>';
      }
      if (cells.h >= 2) {
        var days = Math.min(d.daily.length - 1, cells.h === 2 ? 3 : cells.h === 3 ? 4 : 6);
        html += '<div class="w-days">';
        for (var j = 1; j <= days; j++) {
          var day = d.daily[j];
          var dc = CD.weatherCode(day.code, true);
          html += '<div class="w-day"><span class="w-dname">' + U.dayName(U.parseLocal(day.date)) + '</span>' + U.icon(dc.icon) +
            '<span class="w-range"><b>' + temp(day.max) + '</b> ' + temp(day.min) + '</span>' +
            (cells.w >= 2 && day.precipitation > 0.2 ? '<span class="w-small">' + U.num(day.precipitation, 0) + ' mm</span>' : '') + '</div>';
        }
        html += '</div>';
      }
      return base({ hue: hue, cls: 'w-weather', body: html, value: temp(d.current.temperature), label: now.text, icon: now.icon });
    }
  };

  // ---------------------------------------------------------------- calendar
  function eventTime(ev) {
    if (ev.allDay) return U.relDay(U.parseLocal(ev.start.slice(0, 10))) + ' · all day';
    return U.relDay(ev.start) + ' ' + U.time(ev.start);
  }
  T.calendar = {
    name: 'Calendar', icon: 'calendar_month', size: [2, 2], refreshMs: 5 * 60e3, needs: 'calendar',
    key: function (tile) { return tile.integrationId ? 'calendar:' + tile.integrationId : null; },
    fetch: function (tile) { return U.api('GET', '/api/widgets/calendar/' + encodeURIComponent(tile.integrationId) + '?max=12'); },
    model: function (tile, ctx, cells) {
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : 160;
      var title = tile.label || 'Calendar';
      if (!tile.integrationId) return base({ icon: 'calendar_month', value: title, label: 'Choose a calendar in the tile settings', hue: hue });
      var w = ctx.widget(T.calendar.key(tile));
      if (!w || !w.data) return base({ icon: 'calendar_month', value: w && w.error ? title : '…', label: w && w.error ? w.error : 'Loading calendar', hue: hue });
      var events = w.data.events;
      if (!events.length) return base({ icon: 'event_available', value: 'Nothing planned', label: title, hue: hue });
      if (cells.w === 1 && cells.h === 1) {
        return base({ icon: 'event', value: events[0].title, label: eventTime(events[0]), meta: title, hue: hue, cls: 'w-cal1' });
      }
      var rows = cells.h === 1 ? 2 : cells.h * 3 - 1;
      var html = '<div class="w-calhead">' + U.icon('calendar_month') + '<span>' + U.esc(title) + '</span></div><div class="w-events">';
      U.each(events.slice(0, rows), function (ev) {
        var soon = !ev.allDay && new Date(ev.start) - Date.now() < 3600e3 && new Date(ev.start) > Date.now();
        html += '<div class="w-event' + (soon ? ' w-soon' : '') + '"><div class="w-when">' + U.esc(eventTime(ev)) + '</div><div class="w-what">' + U.esc(ev.title) + '</div></div>';
      });
      html += '</div>';
      return base({ hue: hue, cls: 'w-calendar', body: html, value: events[0].title, label: eventTime(events[0]) });
    }
  };

  // ---------------------------------------------------------------- mail
  T.mail = {
    name: 'Unread messages', icon: 'mail', size: [1, 1], refreshMs: 60e3, needs: 'mail',
    key: function (tile) { return tile.integrationId ? 'mail:' + tile.integrationId : null; },
    fetch: function (tile) { return U.api('GET', '/api/widgets/mail/' + encodeURIComponent(tile.integrationId)); },
    model: function (tile, ctx) {
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : 210;
      var title = tile.label || 'Mail';
      if (!tile.integrationId) return base({ icon: tile.icon || 'mail', value: title, label: tile.url ? 'Open' : 'Choose an account in the tile settings', hue: hue });
      var w = ctx.widget(T.mail.key(tile));
      if (!w || !w.data) return base({ icon: tile.icon || 'mail', value: '…', label: w && w.error ? w.error : title, hue: hue });
      var n = w.data.unread;
      return base({ icon: tile.icon || (n ? 'mark_email_unread' : 'mail'), value: String(n), label: title, meta: n ? 'unread' : 'all read', active: n > 0, hue: hue });
    }
  };

  // ---------------------------------------------------------------- spotify
  CD.spotifyWebUrl = function (uri) {
    var m = /^spotify:(playlist|album|track|artist|show|episode):([A-Za-z0-9]+)/.exec(uri || '');
    return m ? 'https://open.spotify.com/' + m[1] + '/' + m[2] : (uri || 'https://open.spotify.com/');
  };
  T.spotify = {
    name: 'Spotify', icon: 'music_note', size: [2, 1], refreshMs: 15e3,
    key: function (tile) { return tile.integrationId ? 'spotify:' + tile.integrationId : null; },
    fetch: function (tile) { return U.api('GET', '/api/widgets/spotify/' + encodeURIComponent(tile.integrationId) + '/state'); },
    model: function (tile, ctx, cells) {
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : 141;
      var title = tile.label || 'Spotify';
      if (!tile.integrationId) {
        return base({ icon: 'music_note', value: title, label: tile.uri ? 'Open in Spotify' : 'Set a playlist in the tile settings', hue: hue });
      }
      var w = ctx.widget(T.spotify.key(tile));
      var s = w && w.data;
      if (!s) return base({ icon: 'music_note', value: w && w.error ? title : '…', label: w && w.error ? w.error : 'Loading', hue: hue });
      var controls = cells.w >= 2 ? '<div class="w-controls">' +
        '<button type="button" class="w-btn" data-sp="previous" aria-label="Previous">' + U.icon('skip_previous') + '</button>' +
        '<button type="button" class="w-btn w-main" data-sp="' + (s.playing ? 'pause' : 'play') + '" aria-label="' + (s.playing ? 'Pause' : 'Play') + '">' + U.icon(s.playing ? 'pause' : 'play_arrow', '', true) + '</button>' +
        '<button type="button" class="w-btn" data-sp="next" aria-label="Next">' + U.icon('skip_next') + '</button></div>' : '';
      if (!s.track) {
        return base({ hue: hue, cls: 'w-spotify', body: '<div class="w-sp">' + U.icon('music_note', 'w-big') + '<div class="w-sptext"><div class="t-value">' + U.esc(title) + '</div><div class="t-label">' +
          (tile.uri ? 'Tap to play' : 'Nothing playing') + '</div></div></div>' + controls, value: title });
      }
      var art = cells.h >= 2 && s.track.image ? ' style="background-image:url(' + U.esc(s.track.image) + ')"' : '';
      var html = '<div class="w-sp' + (art ? ' w-art' : '') + '"' + art + '>' + (art ? '' : U.icon(s.playing ? 'graphic_eq' : 'music_note', 'w-big')) +
        '<div class="w-sptext"><div class="w-track">' + U.esc(s.track.name) + '</div><div class="t-label">' + U.esc(s.track.artist) + '</div>' +
        (s.device ? '<div class="t-meta">' + U.icon('speaker') + ' ' + U.esc(s.device.name) + '</div>' : '') + '</div></div>' + controls;
      return base({ hue: hue, cls: 'w-spotify', body: html, value: s.track.name, label: s.track.artist, active: s.playing });
    }
  };

  // ---------------------------------------------------------------- scene
  T.scene = {
    name: 'Scene', icon: 'play_circle', size: [1, 1],
    model: function (tile, ctx) {
      var loc = ctx.location(tile.locationId);
      var scene = loc && U.find(loc.scenes || [], function (s) { return s.sceneId === tile.sceneId; });
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : 265;
      if (!scene) return base({ icon: 'play_circle', value: tile.label || 'Scene', label: loc && loc.loaded ? 'Scene not found' : 'Loading', hue: hue });
      return base({ icon: tile.icon || 'play_circle', value: tile.label || scene.name, label: 'Scene', hue: hue, cls: 'w-scene' });
    }
  };

  // ---------------------------------------------------------------- location mode
  CD.modeIcon = function (label) {
    if (/away|poissa/i.test(label)) return 'directions_walk';
    if (/night|yö|sleep|nukku/i.test(label)) return 'bedtime';
    if (/home|koti|paikalla/i.test(label)) return 'home';
    return 'tune';
  };
  T.mode = {
    name: 'Location mode', icon: 'home', size: [1, 1],
    model: function (tile, ctx) {
      var loc = ctx.location(tile.locationId);
      var hue = tile.hue !== undefined && tile.hue !== null ? tile.hue : 228;
      if (!loc || !loc.mode) return base({ icon: 'home', value: '…', label: tile.label || 'Mode', hue: hue });
      return base({ icon: tile.icon || CD.modeIcon(loc.mode.label), value: loc.mode.label, label: tile.label || ((loc.info && loc.info.name) || '') + ' mode', hue: hue });
    }
  };

  // ---------------------------------------------------------------- web link / app launcher
  T.weblink = {
    name: 'Web link or app', icon: 'open_in_new', size: [1, 1],
    model: function (tile) {
      var host = '';
      var m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(tile.url || '');
      if (m) host = m[1].replace(/^www\./, '');
      else if (tile.url) host = tile.url.split(':')[0] + ' app';
      return base({ icon: tile.icon || 'open_in_new', value: tile.label || host || 'Link', label: tile.url ? host : 'Set an address in the tile settings', hue: tile.hue !== undefined && tile.hue !== null ? tile.hue : 228, cls: 'w-weblink' });
    }
  };

  // ---------------------------------------------------------------- rendering
  CD.renderTile = function (tile, ctx, cells) {
    var type = T[tile.type] || T.text;
    var m = type.model(tile, ctx, cells || { w: tile.w, h: tile.h });
    return { model: m, cls: CD.tileClasses(m), hue: m.hue, html: CD.tileInner(m) };
  };

  CD.tileClasses = function (m) {
    var c = ['tile'];
    if (m.active) c.push('is-active');
    if (m.alert) c.push('is-alert');
    if (m.warn) c.push('is-warn');
    if (m.link) c.push('is-link');
    if (m.offline) c.push('offline');
    if (m.loading) c.push('loading');
    if (m.cls) c.push(m.cls);
    if (!m.body && String(m.value).length + String(m.unit || '').length > 8) c.push('long-value');
    return c.join(' ');
  };

  CD.tileInner = function (m) {
    var esc = U.esc;
    var badges = '';
    if (m.offline) badges += '<span class="badge" title="Offline">' + U.icon('cloud_off') + '</span>';
    if (m.warnings && m.warnings.length) {
      badges += '<span class="badge warn" title="' + esc(m.warnings.map(function (w) { return w.text; }).join('\n')) + '">' + U.icon(m.warnings[0].icon, '', true) + '</span>';
    }
    if (m.link) badges += '<span class="badge">' + U.icon('arrow_forward') + '</span>';
    var inner;
    if (m.body) {
      inner = '<div class="t-in t-custom">' + m.body + '</div>';
    } else {
      var sub = '';
      if (m.sub.length) {
        sub = '<div class="t-sub">' + m.sub.map(function (s) {
          return '<span class="chip">' + (s.swatch ? '<span class="dot" style="background:' + s.swatch + '"></span>' : U.icon(s.icon)) + esc(s.text) + '</span>';
        }).join('') + '</div>';
      }
      inner = '<div class="t-in">' +
        '<div class="t-icon' + (m.swatch ? ' swatch' : '') + '"' + (m.swatch ? ' style="background:' + m.swatch + '"' : '') + '>' + U.icon(m.icon, '', m.active || m.alert) + '</div>' +
        '<div class="t-body">' +
        '<div class="t-value">' + esc(m.value) + (m.unit ? '<span class="t-unit">' + esc(m.unit) + '</span>' : '') + '</div>' +
        (m.meta ? '<div class="t-meta">' + esc(m.meta) + '</div>' : '') +
        (m.label ? '<div class="t-label">' + esc(m.label) + '</div>' : '') +
        sub + '</div></div>';
    }
    var level = m.level !== null && m.level !== undefined ? '<div class="t-level"><i style="width:' + U.clamp(m.level, 0, 100) + '%"></i></div>' : '';
    return inner + '<div class="t-badges">' + badges + '<span class="spin"></span></div>' + level;
  };
})();
