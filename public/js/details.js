/* Side sheet + device details (all capabilities with controls), mode chooser, forecast. */
(function () {
  'use strict';
  var U = CD.u;
  var S = CD.state;

  // ================================================================ sheet
  var sheet, body, scrim;
  CD.sheet = {
    view: null,
    open: function (title, html, opts) {
      opts = opts || {};
      sheet = sheet || U.$('#sheet');
      body = body || U.$('.sheet-body', sheet);
      scrim = scrim || U.$('#scrim');
      var wasOpen = sheet.className.indexOf('open') >= 0;
      var keep = opts.keepScroll && wasOpen ? body.scrollTop : 0;
      U.$('.sheet-title', sheet).textContent = title;
      body.innerHTML = html;
      body.scrollTop = keep;
      scrim.className = 'scrim show' + (opts.clear ? ' clear' : '');
      if (!wasOpen) {
        sheet.className = 'sheet open';
        sheet.setAttribute('aria-hidden', 'false');
      }
    },
    isOpen: function () { return !!sheet && sheet.className.indexOf('open') >= 0; },
    close: function () {
      var view = CD.sheet.view;
      CD.sheet.view = null;
      if (view && view.onClose) view.onClose();
      if (!sheet || sheet.className.indexOf('open') < 0) return;
      sheet.className = 'sheet';
      sheet.setAttribute('aria-hidden', 'true');
      scrim.className = 'scrim';
    },
    body: function () { return body || U.$('.sheet-body'); }
  };

  // ================================================================ device details
  var D = CD.details = {};
  var rangeActive = false;
  var stepTimer = null;

  D.open = function (tileId) {
    var t = CD.app.findTile(tileId);
    if (!t) return;
    // Long-press on widgets: show their extra view; never trigger their action (e.g. run a scene).
    if (t.type === 'weather') return D.weather(t);
    if (t.type === 'mode') return D.modes(t);
    if (t.type !== 'device') return;
    var dev = CD.ctx.device(t.locationId, t.deviceId);
    if (!dev) return;
    CD.sheet.view = { mode: 'details', tileId: tileId, locationId: t.locationId, deviceId: t.deviceId };
    D.render();
  };

  function controlHTML(dev, ref, entry, a) {
    var v = a ? a.value : undefined;
    var off = dev.online ? '' : ' disabled';
    var data = ' data-ref="' + U.esc(ref) + '"';
    if (!entry.command) return '';
    switch (entry.control) {
      case 'toggle': {
        var on = entry.active ? entry.active(v) : false;
        return '<button type="button" class="switch' + (on ? ' on' : '') + '" role="switch" aria-checked="' + on + '" aria-label="' + U.esc(entry.label) +
          '" data-ctl="set"' + data + ' data-val="' + U.esc(entry.toggle(v)) + '"' + off + '><i></i></button>';
      }
      case 'lock':
        return '<button type="button" class="btn small" data-ctl="set"' + data + ' data-val="' + entry.toggle(v) + '"' + off + '>' +
          U.icon(v === 'locked' ? 'lock_open' : 'lock') + (v === 'locked' ? 'Unlock' : 'Lock') + '</button>';
      case 'shade':
        return '<div class="btn-row"><button type="button" class="btn small" data-ctl="set"' + data + ' data-val="open"' + off + '>Open</button>' +
          '<button type="button" class="btn small" data-ctl="set"' + data + ' data-val="closed"' + off + '>Close</button></div>';
      case 'level':
        return '<input type="range" min="0" max="100" step="1" value="' + (typeof v === 'number' ? v : 0) + '" data-ctl="range"' + data + ' aria-label="' + U.esc(entry.label) + '"' + off + '>';
      case 'ct':
        return '<input type="range" class="ct" min="2200" max="6500" step="100" value="' + (typeof v === 'number' ? v : 2700) + '" data-ctl="range"' + data + ' aria-label="' + U.esc(entry.label) + '"' + off + '>';
      case 'color':
        return '<div class="hues">' + [0, 8, 17, 33, 50, 64, 75, 88].map(function (h) {
          return '<button type="button" class="swatch" style="background:' + CD.stColor(h, 85) + '" data-ctl="set"' + data + ' data-val="' + h + '" aria-label="' + CD.hueName(h * 3.6) + '"' + off + '></button>';
        }).join('') + '</div>';
      case 'setpoint': {
        var f = entry.format(v, a);
        return '<div class="stepper"><button type="button" data-ctl="step"' + data + ' data-d="-' + entry.step + '" aria-label="Lower"' + off + '>' + U.icon('remove') + '</button>' +
          '<output data-v="' + v + '">' + U.esc(f.value + ' ' + f.unit) + '</output>' +
          '<button type="button" data-ctl="step"' + data + ' data-d="' + entry.step + '" aria-label="Raise"' + off + '>' + U.icon('add') + '</button></div>';
      }
      case 'mode': {
        var opts = entry.options ? entry.options(CD.compOf(dev, ref)) : [];
        return '<select data-ctl="select"' + data + ' aria-label="' + U.esc(entry.label) + '"' + off + '>' + opts.map(function (o) {
          return '<option value="' + U.esc(o) + '"' + (o === v ? ' selected' : '') + '>' + U.esc(U.title(o)) + '</option>';
        }).join('') + '</select>';
      }
    }
    return '';
  }

  D.render = function () {
    var view = CD.sheet.view;
    var t = CD.app.findTile(view.tileId);
    var dev = t && CD.ctx.device(t.locationId, t.deviceId);
    if (!dev) return CD.sheet.close();
    var model = CD.renderTile(t, CD.ctx).model;
    var refs = CD.refsOf(dev);
    var latest = '';
    var rows = '';
    var lastComp = null;
    var multi = Object.keys(dev.components).length > 1;
    U.each(refs, function (ref) {
      var r = CD.splitRef(ref);
      var entry = CD.entryOf(dev, ref);
      var a = CD.read(dev, ref);
      if (a && a.timestamp && a.timestamp > latest) latest = a.timestamp;
      if (multi && r.comp !== lastComp) {
        rows += '<div class="ctl-group">' + U.esc(CD.compLabel(dev, r.comp)) + '</div>';
        lastComp = r.comp;
      }
      var f = CD.formatRef(dev, ref);
      var wide = entry.command && (entry.control === 'level' || entry.control === 'ct' || entry.control === 'color');
      var meta = entry.meta === true && a ? ' · ' + U.ago(a.timestamp) : (typeof entry.meta === 'function' && entry.meta(a, CD.compOf(dev, ref), r.cap) ? ' · ' + entry.meta(a, CD.compOf(dev, ref), r.cap) : '');
      rows += '<div class="ctl-row' + (wide ? ' wide' : '') + '">' + U.icon(entry.icon(a && a.value, dev), 'ctl-ic') +
        '<div class="ctl-main"><div class="ctl-name">' + U.esc(entry.label) + '</div><div class="ctl-val">' + U.esc(f.value + (f.unit ? ' ' + f.unit : '') + meta) + '</div></div>' +
        '<div class="ctl">' + controlHTML(dev, ref, entry, a) + '</div></div>';
    });
    var status = dev.online
      ? '<span class="status">Online' + (latest ? ' · updated ' + U.ago(latest) : '') + '</span>'
      : '<span class="status off">Offline' + (latest ? ' · last seen ' + U.ago(latest) : '') + '</span>';
    var html = '<div class="det-head"><div class="det-ic" style="--h:' + model.hue + '">' + U.icon(CD.deviceIcon(dev)) + '</div>' +
      '<div><div class="det-name">' + U.esc(dev.label) + '</div><div class="dev-sub">' + U.esc([dev.room, dev.model].filter(Boolean).join(' · ')) + '</div>' + status + '</div></div>' +
      '<div class="ctl-list">' + (rows || '<div class="ctl-row"><div class="ctl-main muted">No readable capabilities.</div></div>') + '</div>' +
      (S.device.kiosk ? '' : '<button type="button" class="btn block" data-ctl="edit-tile">' + U.icon('tune') + 'Edit this tile</button>') +
      '<p class="muted small">Long-press or right-click any tile to open this view.</p>';
    CD.sheet.open('Device', html, { keepScroll: true });
  };

  D.onUpdate = function (locId, changed) {
    var view = CD.sheet.view;
    if (!view || view.mode !== 'details' || view.locationId !== locId || !changed[view.deviceId] || rangeActive) return;
    D.render();
  };

  function currentDevice() {
    var view = CD.sheet.view;
    return view ? CD.ctx.device(view.locationId, view.deviceId) : null;
  }

  function bind() {
    var b = U.$('#sheet');
    U.on(b, 'click', '[data-ctl]', function (e, btn) {
      var view = CD.sheet.view;
      var kind = btn.getAttribute('data-ctl');
      if (kind === 'edit-tile') {
        var id = view.tileId;
        CD.sheet.close();
        CD.edit.enter();
        return CD.edit.openConfig(id);
      }
      if (kind === 'mode-set') return D.setMode(btn.getAttribute('data-loc'), btn.getAttribute('data-mode'));
      var dev = currentDevice();
      if (!dev) return;
      var ref = btn.getAttribute('data-ref');
      if (kind === 'set') {
        var raw = btn.getAttribute('data-val');
        return CD.app.command(view.locationId, dev, ref, isNaN(raw) ? raw : +raw);
      }
      if (kind === 'step') {
        // Show the new number immediately; send one command when tapping stops.
        var entry = CD.entryOf(dev, ref);
        var out = btn.parentNode.querySelector('output');
        var nv = U.clamp(Math.round((+out.getAttribute('data-v') + +btn.getAttribute('data-d')) * 2) / 2, entry.min, entry.max);
        var f = entry.format(nv, CD.read(dev, ref));
        out.setAttribute('data-v', nv);
        out.textContent = f.value + ' ' + f.unit;
        clearTimeout(stepTimer);
        stepTimer = setTimeout(function () { CD.app.command(view.locationId, dev, ref, nv); }, 700);
      }
    });
    b.addEventListener('change', function (e) {
      var kind = e.target.getAttribute && e.target.getAttribute('data-ctl');
      if (kind !== 'range' && kind !== 'select') return;
      var dev = currentDevice();
      if (!dev) return;
      var ref = e.target.getAttribute('data-ref');
      CD.app.command(CD.sheet.view.locationId, dev, ref, kind === 'range' ? +e.target.value : e.target.value);
    }, false);
    b.addEventListener('input', function (e) {
      if (!e.target.getAttribute || e.target.getAttribute('data-ctl') !== 'range') return;
      var dev = currentDevice();
      var entry = dev && CD.entryOf(dev, e.target.getAttribute('data-ref'));
      if (!entry) return;
      var f = entry.format(+e.target.value, { unit: entry.unit });
      var row = U.closest(e.target, '.ctl-row');
      if (row) row.querySelector('.ctl-val').textContent = f.value + ' ' + f.unit;
    }, false);
    var down = function (e) { if (e.target.type === 'range') rangeActive = true; };
    var up = function () { if (rangeActive) { rangeActive = false; } };
    b.addEventListener('touchstart', down, false);
    b.addEventListener('mousedown', down, false);
    window.addEventListener('touchend', up, false);
    window.addEventListener('mouseup', up, false);
    U.$('.sheet-close', b).addEventListener('click', CD.sheet.close, false);
    U.$('#scrim').addEventListener('click', CD.sheet.close, false);
  }

  // ================================================================ location mode chooser
  D.modes = function (t) {
    var loc = CD.ctx.location(t.locationId);
    if (!loc || !loc.modes || !loc.modes.length) return CD.app.toast('This location has no modes');
    CD.sheet.view = { mode: 'modes', tileId: t.id };
    var html = '<p class="muted">Changing the mode can trigger your SmartThings Routines.</p><div class="mode-list">' + loc.modes.map(function (m) {
      var on = loc.mode && loc.mode.id === m.id;
      return '<button type="button" class="pick' + (on ? ' current' : '') + '" data-ctl="mode-set" data-loc="' + U.esc(t.locationId) + '" data-mode="' + U.esc(m.id) + '">' +
        '<span class="dev-ic">' + U.icon(CD.modeIcon(m.label), '', on) + '</span><span class="pick-main">' + U.esc(m.label) + '</span>' + (on ? U.icon('check') : '') + '</button>';
    }).join('') + '</div>';
    CD.sheet.open(((loc.info && loc.info.name) || 'Location') + ' mode', html);
  };
  D.setMode = function (locId, modeId) {
    CD.sheet.close();
    U.api('PUT', '/api/locations/' + encodeURIComponent(locId) + '/mode', { modeId: modeId }).then(function () {
      var loc = CD.ctx.location(locId);
      var m = U.find(loc.modes, function (x) { return x.id === modeId; });
      if (m) loc.mode = m;
      CD.app.onLocationUpdate(locId, [], true);
    }, function (e) { CD.app.toast('Changing the mode failed: ' + e.message); });
  };

  // ================================================================ weather forecast
  D.weather = function (t) {
    var key = CD.tileTypes.weather.key(t, CD.ctx);
    var w = key && CD.ctx.widget(key);
    if (!w || !w.data) return CD.app.refreshWidgets(true);
    var d = w.data;
    var hours = d.hourly.slice(0, 12).map(function (h) {
      var c = CD.weatherCode(h.code, h.isDay);
      return '<div class="fc-hour"><div>' + h.time.slice(11, 16) + '</div>' + U.icon(c.icon) + '<div><b>' + U.num(Math.round(h.temperature), 0) + '°</b></div>' +
        '<div class="muted small">' + (h.precipProbability || 0) + ' %</div></div>';
    }).join('');
    var days = d.daily.map(function (day) {
      var c = CD.weatherCode(day.code, true);
      return '<div class="ctl-row">' + U.icon(c.icon, 'ctl-ic') + '<div class="ctl-main"><div class="ctl-name">' + U.esc(U.relDay(U.parseLocal(day.date))) + '</div>' +
        '<div class="ctl-val">' + U.esc(c.text) + (day.precipitation > 0.1 ? ' · ' + U.num(day.precipitation, 1) + ' mm' : '') + '</div></div>' +
        '<div class="ctl"><b>' + U.num(Math.round(day.max), 0) + '°</b> <span class="muted">' + U.num(Math.round(day.min), 0) + '°</span></div></div>';
    }).join('');
    var sun = d.daily[0] ? '<p class="muted small">Sunrise ' + d.daily[0].sunrise.slice(11, 16) + ' · sunset ' + d.daily[0].sunset.slice(11, 16) + ' · Open-Meteo</p>' : '';
    CD.sheet.view = { mode: 'weather', tileId: t.id };
    CD.sheet.open(t.label || 'Weather', '<div class="fc-hours">' + hours + '</div><div class="ctl-list">' + days + '</div>' + sun);
  };

  CD.details.bind = bind;
})();
