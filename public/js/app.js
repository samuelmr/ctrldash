/*
 * Ctrl- client: state, routing, dashboard rendering, live updates and tile actions.
 * Edit mode lives in edit.js, device details in details.js, other screens in screens.js.
 */
(function () {
  'use strict';
  var U = CD.u;
  var L = CD.layout;

  var FLOW_MIN_CELL = 92; // narrower cells switch the grid to automatic flow (phones)
  var MAX_ROWSPAN = 8;

  var S = CD.state = {
    me: null,
    dashboards: [],
    currentId: null,
    editing: false,
    snapshot: null,
    locations: {}, // locationId -> { loaded, epoch, version, devices, info, rooms, scenes, modes, mode, error }
    widgets: {}, // key -> { data, error, at, loading }
    pending: {}, // deviceId -> timestamp
    selectedId: null,
    navStack: [],
    device: U.store.get('device', {}) // per-device settings: startDashboard, kiosk, theme
  };

  // Context handed to tile models (tiles.js).
  var ctx = CD.ctx = {
    dashboards: S.dashboards,
    device: function (locId, devId) { var l = S.locations[locId]; return l && l.devices ? l.devices[devId] : null; },
    location: function (locId) { return S.locations[locId] || null; },
    widget: function (key) { return S.widgets[key] || null; },
    defaultCoords: function (locId) {
      var l = S.locations[locId];
      if (l && l.info && typeof l.info.latitude === 'number') return { lat: l.info.latitude, lon: l.info.longitude };
      var conns = (S.me && S.me.connections) || [];
      for (var i = 0; i < conns.length; i++) {
        var locs = conns[i].locations || [];
        for (var j = 0; j < locs.length; j++) {
          if ((!locId || locs[j].locationId === locId) && typeof locs[j].latitude === 'number') return { lat: locs[j].latitude, lon: locs[j].longitude };
        }
      }
      return null;
    }
  };

  var app = CD.app = {};
  var el = {};

  app.dash = function () { return U.find(S.dashboards, function (d) { return d.id === S.currentId; }); };
  app.findTile = function (id) { var d = app.dash(); return d ? U.find(d.tiles, function (t) { return t.id === id; }) : null; };
  app.locationsOfMe = function () {
    var out = [];
    U.each((S.me && S.me.connections) || [], function (c) {
      U.each(c.locations || [], function (l) { out.push({ locationId: l.locationId, name: l.name, status: c.status, provider: c.provider }); });
    });
    return out;
  };
  app.saveDevice = function () { U.store.set('device', S.device); };

  // ================================================================ theme
  app.applyTheme = function () {
    var d = app.dash();
    var t = S.device.theme || (d && d.theme) || 'auto';
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
  };

  // ================================================================ persistence
  var saveTimers = {};
  app.saveDashboard = function (d, immediate) {
    clearTimeout(saveTimers[d.id]);
    var run = function () {
      U.api('PUT', '/api/dashboards/' + encodeURIComponent(d.id), d).then(null, function (e) {
        app.toast('Saving failed: ' + e.message);
      });
    };
    if (immediate) run(); else saveTimers[d.id] = setTimeout(run, 400);
  };

  // ================================================================ live updates
  var loops = {};
  CD.live = {
    // Keeps one long-poll loop per location that the current screen needs.
    sync: function (locIds) {
      var want = {};
      U.each(locIds, function (id) { if (id) want[id] = true; });
      for (var id in loops) if (!want[id]) CD.live.stop(id);
      for (var w in want) if (!loops[w]) CD.live.start(w);
    },
    start: function (locId) {
      var loop = loops[locId] = { stopped: false, xhr: null, failures: 0 };
      var L0 = S.locations[locId] || (S.locations[locId] = { loaded: false, epoch: '', version: 0, devices: {}, scenes: [], modes: [], rooms: [] });
      var tick = function () {
        if (loop.stopped) return;
        var url = '/api/locations/' + encodeURIComponent(locId) + '/state?' +
          U.query({ since: L0.version, epoch: L0.epoch, wait: L0.loaded && L0.epoch ? 1 : undefined });
        U.api('GET', url, undefined, { timeout: 45000, onXhr: function (x) { loop.xhr = x; } }).then(function (data) {
          if (loop.stopped) return;
          var changed = CD.live.apply(L0, data);
          app.onLocationUpdate(locId, changed, data.full || data.location !== undefined);
          // The answer can carry an error (SmartThings doesn't respond): slow down as for a failed request.
          loop.failures = data.error ? loop.failures + 1 : 0;
          setTimeout(tick, data.error ? Math.min(30000, 2000 * loop.failures) : 30);
        }, function (err) {
          if (loop.stopped || err.aborted) return;
          if (err.status === 404) {
            L0.loaded = true;
            L0.error = 'not-connected';
            app.onLocationUpdate(locId, [], true);
            return setTimeout(tick, 60000);
          }
          if (err.status === 401) return app.route();
          loop.failures++;
          setTimeout(tick, err.timeout ? 100 : Math.min(30000, 2000 * loop.failures));
        });
      };
      tick();
    },
    stop: function (locId) {
      var loop = loops[locId];
      if (!loop) return;
      loop.stopped = true;
      if (loop.xhr) try { loop.xhr.abort(); } catch (e) { /* ignore */ }
      delete loops[locId];
    },
    // Restart every loop (e.g. after the iPad wakes up).
    kick: function () {
      var ids = Object.keys(loops);
      U.each(ids, CD.live.stop);
      U.each(ids, CD.live.start);
    },
    apply: function (L0, data) {
      var changed = [];
      if (data.full) L0.devices = {};
      L0.epoch = data.epoch;
      L0.version = data.version;
      L0.error = data.error || null;
      L0.loaded = true;
      if (data.location !== undefined) {
        L0.info = data.location;
        L0.rooms = data.rooms || [];
        L0.scenes = data.scenes || [];
        L0.modes = data.modes || [];
        L0.mode = data.mode || null;
      }
      U.each(data.devices || [], function (d) {
        L0.devices[d.deviceId] = d;
        changed.push(d.deviceId);
        delete S.pending[d.deviceId];
      });
      U.each(data.removed || [], function (id) { delete L0.devices[id]; changed.push(id); });
      return changed;
    }
  };

  app.onLocationUpdate = function (locId, changedIds, meta) {
    var d = app.dash();
    if (!d || el.grid.style.display === 'none') return;
    var changed = {};
    U.each(changedIds, function (id) { changed[id] = true; });
    U.each(d.tiles, function (t) {
      if (t.type === 'link' || t.type === 'weather' ||
        (t.locationId === locId && (meta || t.type !== 'device' || changed[t.deviceId]))) app.paint(t);
    });
    if (CD.details && CD.details.onUpdate) CD.details.onUpdate(locId, changed);
  };

  // Locations needed by the current dashboard (and by the dashboards its links point to, for summaries).
  app.neededLocations = function () {
    var d = app.dash();
    var ids = [];
    if (!d) return ids;
    var add = function (dash) { U.each(dash.tiles, function (t) { if (t.locationId) ids.push(t.locationId); }); };
    add(d);
    U.each(d.tiles, function (t) {
      if (t.type !== 'link') return;
      var target = U.find(S.dashboards, function (x) { return x.id === t.target; });
      if (target) add(target);
    });
    return U.unique(ids);
  };

  // ================================================================ widget data
  app.refreshWidgets = function (force) {
    var d = app.dash();
    if (!d) return;
    U.each(d.tiles, function (t) {
      var type = CD.tileTypes[t.type];
      if (!type || !type.fetch || !type.key) return;
      var key = type.key(t, ctx);
      if (!key) return;
      var w = S.widgets[key] || (S.widgets[key] = { at: 0 });
      if (w.loading || (!force && Date.now() - w.at < (type.refreshMs || 60000))) return;
      w.loading = true;
      type.fetch(t, ctx).then(function (data) {
        w.data = data; w.error = null; w.at = Date.now(); w.loading = false;
        app.paintKey(key);
      }, function (e) {
        w.error = e.message; w.at = Date.now() - (type.refreshMs || 60000) + 30000; w.loading = false; // retry in 30 s
        app.paintKey(key);
      });
    });
  };
  app.paintKey = function (key) {
    var d = app.dash();
    if (!d) return;
    U.each(d.tiles, function (t) {
      var type = CD.tileTypes[t.type];
      if (type && type.key && type.key(t, ctx) === key) app.paint(t);
    });
  };

  // ================================================================ layout & rendering
  var M = null;
  var tileEls = {};
  app.override = null; // preview layout while dragging (edit.js)

  app.measure = function () {
    var d = app.dash();
    var W = el.grid.clientWidth || 1;
    var gap = W < 600 ? 8 : 12;
    var cols = d.columns;
    var cw = (W - gap * (cols - 1)) / cols;
    var flowMode = cw < FLOW_MIN_CELL;
    if (flowMode) {
      cols = U.clamp(Math.floor((W + gap) / (FLOW_MIN_CELL + 14 + gap)), 2, d.columns);
      cw = (W - gap * (cols - 1)) / cols;
    }
    var base = app.override || d.tiles.map(L.rectOf);
    var rects = flowMode ? L.flow(base, cols) : base;
    var used = 0;
    U.each(rects, function (r) { used = Math.max(used, r.y + r.h); });
    var editRows = S.editing && !flowMode;
    var ch = cw;
    if (d.fit && !flowMode) {
      var top = el.grid.getBoundingClientRect().top + (window.pageYOffset || 0);
      var n = Math.max(1, used + (editRows ? 1 : 0));
      ch = U.clamp((window.innerHeight - top - 16 - gap * (n - 1)) / n, 64, cw * 1.25);
    }
    var byId = {};
    U.each(rects, function (r) { byId[r.id] = r; });
    M = { W: W, gap: gap, cols: cols, cw: cw, ch: ch, flowMode: flowMode, rows: Math.max(1, used + (editRows ? (d.fit ? 1 : 2) : 0)), rects: byId };
    app.M = M;
    return M;
  };

  app.px = function (r) {
    return { left: r.x * (M.cw + M.gap), top: r.y * (M.ch + M.gap), width: r.w * M.cw + (r.w - 1) * M.gap, height: r.h * M.ch + (r.h - 1) * M.gap };
  };

  // Size classes replace CSS container queries (iOS 9).
  function sizeTile(node, w, h) {
    var min = Math.min(w, h);
    node.style.fontSize = U.clamp(Math.round(min * 0.105), 11, 24) + 'px';
    var c = node.className.replace(/\s*sz-(small|wide|tall|big|sub)\b/g, '');
    if (min < 120) c += ' sz-small';
    if (w / h >= 1.8) c += ' sz-wide';
    if (h / w >= 1.8) c += ' sz-tall';
    if (min >= 250) c += ' sz-big';
    if (w >= 220) c += ' sz-sub';
    node.className = c;
  }

  app.place = function (node, r) {
    var p = app.px(r);
    node.style.left = p.left + 'px';
    node.style.top = p.top + 'px';
    node.style.width = p.width + 'px';
    node.style.height = p.height + 'px';
    if (node.className.indexOf('tile') >= 0) sizeTile(node, p.width, p.height);
  };

  app.layout = function () {
    if (!app.dash() || el.grid.style.display === 'none') return;
    app.measure();
    el.grid.style.height = (M.rows * (M.ch + M.gap) - M.gap) + 'px';
    el.grid.className = 'grid' + (S.editing ? ' editing' : '') + (M.flowMode ? ' flow' : '');
    for (var id in tileEls) {
      if (CD.edit && CD.edit.isDragging(id)) continue;
      var r = M.rects[id];
      if (!r) continue;
      var t = app.findTile(id);
      var before = tileEls[id].getAttribute('data-cells');
      var cells = r.w + 'x' + r.h;
      app.place(tileEls[id], r);
      if (before !== cells && t && (t.type !== 'device')) app.paint(t); // widgets depend on cell size
    }
    if (CD.edit) CD.edit.renderCells();
    el.notice.style.display = S.editing && M.flowMode ? '' : 'none';
  };

  app.paint = function (t) {
    var node = tileEls[t.id];
    if (!node || !M) return;
    var r = M.rects[t.id] || t;
    var out = CD.renderTile(t, ctx, { w: r.w, h: r.h });
    var pending = t.deviceId && S.pending[t.deviceId];
    var sizeCls = (node.className.match(/\bsz-(small|wide|tall|big|sub)\b/g) || []).join(' ');
    node.className = out.cls + (pending ? ' pending' : '') + (S.selectedId === t.id ? ' selected' : '') +
      (CD.edit && CD.edit.isDragging(t.id) ? ' dragging' : '') + (sizeCls ? ' ' + sizeCls : '');
    node.style.setProperty('--h', out.hue);
    var prev = node.getAttribute('data-v');
    var now = out.model.value + (out.model.unit || '');
    node.innerHTML = out.html + (S.editing ? CD.edit.chrome : '');
    if (prev !== null && prev !== now && !S.editing && t.type === 'device') {
      var v = node.querySelector('.t-value');
      if (v) v.className += ' flash';
    }
    node.setAttribute('data-v', now);
    node.setAttribute('data-cells', r.w + 'x' + r.h);
    node.setAttribute('aria-label', out.model.link ? 'Open ' + out.model.value : (out.model.label + ': ' + out.model.value + ' ' + (out.model.unit || '')));
  };

  app.render = function () {
    var d = app.dash();
    app.applyTheme();
    app.renderBar();
    for (var id in tileEls) tileEls[id].parentNode.removeChild(tileEls[id]);
    tileEls = {};
    app.tileEls = tileEls;
    if (!d) return;
    document.title = d.name + ' · Ctrl-';
    el.grid.style.display = '';
    el.screen.style.display = 'none';
    el.grid.className = 'grid' + (S.editing ? ' editing' : '');
    app.measure();
    U.each(d.tiles, function (t) {
      var node = document.createElement('div');
      node.setAttribute('data-id', t.id);
      node.setAttribute('tabindex', '0');
      node.setAttribute('role', 'button');
      node.className = 'tile';
      el.grid.appendChild(node);
      tileEls[t.id] = node;
    });
    app.layout();
    U.each(d.tiles, app.paint);
    el.empty.style.display = d.tiles.length ? 'none' : '';
    CD.live.sync(app.neededLocations());
    app.refreshWidgets();
  };

  // ================================================================ header bar
  app.renderBar = function () {
    var d = app.dash();
    var bar = el.bar;
    bar.className = 'bar' + (S.editing ? ' editing' : '') + (S.device.kiosk && !S.editing ? ' kiosk' : '');
    var root = document.documentElement;
    root.className = root.className.replace(/\s*\bkiosk\b/g, '') + (S.device.kiosk ? ' kiosk' : '');
    if (S.editing) {
      bar.innerHTML =
        '<div class="bar-title">' + U.icon('edit_square') + '<span class="name"><span class="hide-narrow">Editing </span><b>' + U.esc(d.name) + '</b></span></div>' +
        '<div class="spacer"></div>' +
        '<span class="edit-hint">Drag to move · drag the corner to resize · tap to configure</span>' +
        '<button class="btn" type="button" data-cmd="add">' + U.icon('add') + '<span class="lbl">Add tile</span></button>' +
        '<button class="btn" type="button" data-cmd="settings" aria-label="Dashboard settings">' + U.icon('tune') + '<span class="lbl">Dashboard</span></button>' +
        '<button class="btn ghost" type="button" data-cmd="cancel">Cancel</button>' +
        '<button class="btn primary" type="button" data-cmd="done">' + U.icon('check') + '<span>Done</span></button>';
      return;
    }
    var home = app.homeDashboardId();
    var showBack = S.navStack.length > 0 || (d && home && d.id !== home);
    bar.innerHTML =
      (showBack ? '<button class="icon-btn" type="button" data-cmd="back" aria-label="Back">' + U.icon('arrow_back') + '</button>' : '') +
      '<button class="dash-btn" type="button" data-cmd="menu" aria-haspopup="true">' + U.icon(d ? d.icon : 'grid_view') +
      '<span class="name">' + U.esc(d ? d.name : 'Ctrl-') + '</span>' + U.icon('keyboard_arrow_down', 'caret') + '</button>' +
      '<div class="spacer"></div>' +
      '<div class="clock" id="clock"></div>' +
      (S.device.kiosk ? '' : '<button class="btn" type="button" data-cmd="edit">' + U.icon('edit') + '<span class="lbl">Edit</span></button>');
    app.tickClock();
  };

  var lastMinute = -1;
  app.tickClock = function () {
    var c = document.getElementById('clock');
    var now = new Date();
    if (c) c.innerHTML = U.time(now) + '<small>' + U.dateShort(now) + '</small>';
    if (now.getMinutes() !== lastMinute) {
      lastMinute = now.getMinutes();
      var d = app.dash();
      if (d && el.grid.style.display !== 'none') U.each(d.tiles, function (t) { if (t.type === 'clock' || t.type === 'calendar' || t.type === 'device') app.paint(t); });
    }
  };

  var commands = {
    back: function () { if (S.navStack.length) history.back(); else app.go(app.homeDashboardId()); },
    menu: function (b) { app.toggleMenu(b); },
    edit: function () { CD.edit.enter(); },
    add: function () { CD.edit.openAdd({}); },
    settings: function () { CD.edit.dashboardSettings(); },
    cancel: function () { CD.edit.finish(false); },
    done: function () { CD.edit.finish(true); }
  };

  // ================================================================ dashboard menu
  app.toggleMenu = function (anchor) {
    if (el.menu.style.display !== 'none') return app.closeMenu();
    var html = '';
    U.each(S.dashboards, function (d) {
      html += '<button type="button" class="menu-item' + (d.id === S.currentId ? ' current' : '') + '" data-go="' + U.esc(d.id) + '">' +
        U.icon(d.icon) + '<span>' + U.esc(d.name) + '</span><span class="menu-meta">' + d.tiles.length + '</span></button>';
    });
    html += '<hr><button type="button" class="menu-item" data-mcmd="new">' + U.icon('add') + '<span>New dashboard</span></button>' +
      '<button type="button" class="menu-item" data-mcmd="dashboards">' + U.icon('dashboard_customize') + '<span>All dashboards</span></button>' +
      '<button type="button" class="menu-item" data-mcmd="settings">' + U.icon('settings') + '<span>Settings</span></button>';
    el.menu.innerHTML = html;
    var r = anchor.getBoundingClientRect();
    el.menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 276)) + 'px';
    el.menu.style.top = (r.bottom + 6) + 'px';
    el.menu.style.display = '';
  };
  app.closeMenu = function () { el.menu.style.display = 'none'; };

  // ================================================================ navigation
  app.homeDashboardId = function () {
    var id = S.device.startDashboard;
    if (id && U.find(S.dashboards, function (d) { return d.id === id; })) return id;
    return S.dashboards.length ? S.dashboards[0].id : null;
  };

  app.go = function (id, viaLink) {
    if (!U.find(S.dashboards, function (d) { return d.id === id; })) return app.toast('That dashboard no longer exists');
    if (viaLink) S.navStack.push(S.currentId);
    location.hash = '#/d/' + encodeURIComponent(id);
  };

  app.showScreen = function (html) {
    for (var id in tileEls) tileEls[id].parentNode.removeChild(tileEls[id]);
    tileEls = {};
    el.grid.style.display = 'none';
    el.empty.style.display = 'none';
    el.notice.style.display = 'none';
    el.screen.style.display = '';
    el.screen.innerHTML = html;
    CD.live.sync([]);
    window.scrollTo(0, 0);
  };

  app.route = function () {
    var hash = location.hash || '';
    app.closeMenu();
    if (CD.sheet) CD.sheet.close();
    if (!S.me || !S.me.user) {
      if (hash.indexOf('#/share/') === 0) U.store.set('pendingShare', hash);
      return CD.screens.login();
    }
    var pendingShare = U.store.get('pendingShare', null);
    if (pendingShare) {
      U.store.set('pendingShare', null);
      if (hash !== pendingShare) {
        location.hash = pendingShare; // hashchange routes again
        return;
      }
    }
    var m;
    if ((m = /^#\/share\/([\w-]+)/.exec(hash))) return CD.screens.share(m[1]);
    if (/^#\/settings/.test(hash)) return CD.screens.settings(hash);
    if (/^#\/dashboards/.test(hash)) return CD.screens.dashboards();
    m = /^#\/d\/([^?]+)/.exec(hash);
    var id = m ? decodeURIComponent(m[1]) : null;
    var d = id && U.find(S.dashboards, function (x) { return x.id === id; });
    if (!d) {
      var home = app.homeDashboardId();
      if (home) { location.replace('#/d/' + encodeURIComponent(home)); return; }
      return CD.screens.welcome();
    }
    if (S.editing && d.id !== S.currentId) CD.edit.finish(true);
    if (S.navStack.length && S.navStack[S.navStack.length - 1] === d.id) S.navStack.pop();
    S.currentId = d.id;
    app.render();
    window.scrollTo(0, 0);
    if (S.editAfterRoute) { S.editAfterRoute = false; CD.edit.enter(); }
  };

  // ================================================================ tile actions
  app.tapBehaviour = function (t) {
    if (t.type !== 'device') return { kind: t.type };
    var dev = ctx.device(t.locationId, t.deviceId);
    if (!dev) return { kind: 'none' };
    var prim = CD.primaryRef(t, dev);
    var mode = t.tap || 'auto';
    if (mode === 'none') return { kind: 'none' };
    if (mode === 'details' || !prim) return { kind: 'details' };
    var entry = CD.entryOf(dev, prim);
    if (entry.toggle && entry.command) return { kind: 'toggle', ref: prim };
    if (mode === 'toggle') {
      var sw = CD.findRef(dev, 'switch', CD.splitRef(prim).comp);
      if (sw) return { kind: 'toggle', ref: sw };
    }
    return { kind: 'details' };
  };

  function openUrl(url) {
    if (!url) return;
    if (/^https?:/i.test(url)) window.open(url, '_blank');
    else window.location.href = url; // app schemes (message://, spotify:, …)
  }
  app.openUrl = openUrl;

  app.primaryAction = function (id) {
    var t = app.findTile(id);
    if (!t) return;
    var b = app.tapBehaviour(t);
    switch (b.kind) {
      case 'link': return app.go(t.target, true);
      case 'details': return CD.details.open(t.id);
      case 'toggle': {
        var dev = ctx.device(t.locationId, t.deviceId);
        if (!dev.online) return app.toast(dev.label + ' is offline');
        var cur = CD.read(dev, b.ref);
        return app.command(t.locationId, dev, b.ref, CD.entryOf(dev, b.ref).toggle(cur && cur.value));
      }
      case 'scene': return app.runScene(t);
      case 'mode': return CD.details.modes(t);
      case 'weblink':
        if (!t.url) return CD.edit.enter(), CD.edit.openConfig(t.id);
        return openUrl(t.url);
      case 'mail': {
        var w = ctx.widget(CD.tileTypes.mail.key(t) || '');
        return openUrl(t.url || (w && w.data && w.data.openUrl));
      }
      case 'spotify': return app.spotify(t, null);
      case 'calendar': return t.url ? openUrl(t.url) : app.refreshWidgets(true);
      case 'weather': return CD.details.weather(t);
      default: return null;
    }
  };

  // Optimistic update + command; the long-poll confirms the reported state.
  app.command = function (locId, dev, ref, value, confirmed) {
    var entry = CD.entryOf(dev, ref);
    var ask = !confirmed && entry.confirm && entry.confirm(value, dev);
    if (ask) {
      return CD.modal.confirm(ask.title, ask.text, ask.ok, function () { app.command(locId, dev, ref, value, true); });
    }
    var r = CD.splitRef(ref);
    var c = entry.command(value, dev);
    var a = CD.read(dev, ref);
    var previous = a ? a.value : undefined;
    if (a && entry.attr) a.value = value;
    S.pending[dev.deviceId] = Date.now();
    app.onLocationUpdate(locId, [dev.deviceId], false);
    U.api('POST', '/api/locations/' + encodeURIComponent(locId) + '/devices/' + encodeURIComponent(dev.deviceId) + '/commands', {
      commands: [{ component: r.comp, capability: r.cap, command: c.command, arguments: c.arguments }]
    }).then(function () {
      setTimeout(function () {
        if (S.pending[dev.deviceId]) { delete S.pending[dev.deviceId]; app.onLocationUpdate(locId, [dev.deviceId], false); }
      }, 9000);
    }, function (e) {
      if (a) a.value = previous;
      delete S.pending[dev.deviceId];
      app.onLocationUpdate(locId, [dev.deviceId], false);
      app.toast(dev.label + ': ' + e.message);
    });
  };

  app.runScene = function (t) {
    var node = tileEls[t.id];
    if (node) node.className += ' pending';
    U.api('POST', '/api/locations/' + encodeURIComponent(t.locationId) + '/scenes/' + encodeURIComponent(t.sceneId) + '/execute', {}).then(function () {
      var m = CD.renderTile(t, ctx).model;
      app.toast(m.value + ' ✓');
      app.paint(t);
    }, function (e) {
      app.paint(t);
      app.toast('Scene failed: ' + e.message);
    });
  };

  app.spotify = function (t, action) {
    if (!t.integrationId) return openUrl(CD.spotifyWebUrl(t.uri));
    var w = ctx.widget(CD.tileTypes.spotify.key(t)) || {};
    var s = w.data;
    if (!action) action = s && s.playing ? 'pause' : 'play';
    var body = { action: action, deviceId: t.spotifyDevice || undefined };
    if (action === 'play' && t.uri && !(s && s.track)) body.uri = t.uri;
    var node = tileEls[t.id];
    if (node) node.className += ' pending';
    U.api('POST', '/api/widgets/spotify/' + encodeURIComponent(t.integrationId) + '/command', body).then(function () {
      setTimeout(function () { w.at = 0; app.refreshWidgets(); }, 800);
    }, function (e) {
      app.paint(t);
      app.toast(e.message);
    });
  };

  // ================================================================ toast & modal
  var toastTimer = null;
  app.toast = function (msg, actionLabel, action) {
    el.toast.innerHTML = '<span>' + U.esc(msg) + '</span>' + (actionLabel ? '<button type="button" class="toast-btn">' + U.esc(actionLabel) + '</button>' : '');
    el.toast.className = 'toast show';
    if (action) {
      el.toast.querySelector('button').onclick = function () { el.toast.className = 'toast'; action(); };
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.className = 'toast'; }, action ? 6000 : 3000);
  };

  CD.modal = {
    // opts: { title, body (HTML), buttons: [{ label, value, cls }], onClose(value, form), onOpen(form) }
    open: function (opts) {
      var root = el.modal;
      var btns = (opts.buttons || []).map(function (b) {
        return '<button type="' + (b.submit ? 'submit' : 'button') + '" class="btn ' + (b.cls || '') + '" data-value="' + U.esc(b.value) + '">' + U.esc(b.label) + '</button>';
      }).join('');
      root.innerHTML = '<form class="modal" novalidate>' + (opts.title ? '<h2>' + U.esc(opts.title) + '</h2>' : '') + (opts.body || '') +
        '<div class="modal-actions">' + btns + '</div></form>';
      root.style.display = '';
      var form = root.querySelector('form');
      var done = false;
      var close = function (value) {
        if (done) return;
        if (value === 'ok' && opts.validate) {
          var problem = opts.validate(form);
          if (problem) return app.toast(problem);
        }
        done = true;
        root.style.display = 'none';
        root.innerHTML = '';
        CD.modal.current = null;
        if (opts.onClose) opts.onClose(value, form);
      };
      CD.modal.current = close;
      form.addEventListener('submit', function (e) { e.preventDefault(); close('ok'); });
      U.on(form, 'click', '[data-value]', function (e, b) {
        if (b.type === 'submit') return;
        close(b.getAttribute('data-value'));
      });
      if (opts.onOpen) opts.onOpen(form);
      var first = form.querySelector('input:not([type=hidden]),select,textarea');
      if (first && !('ontouchstart' in window)) first.focus();
      return close;
    },
    confirm: function (title, text, okLabel, onOk) {
      CD.modal.open({
        title: title, body: '<p>' + U.esc(text) + '</p>',
        buttons: [{ label: okLabel, value: 'ok', cls: 'danger-fill', submit: true }, { label: 'Cancel', value: 'cancel', cls: 'ghost' }],
        onClose: function (v) { if (v === 'ok') onOk(); }
      });
    }
  };

  // ================================================================ input on tiles
  var press = null, longPressed = false, suppressClick = false;
  function suppress() { suppressClick = true; setTimeout(function () { suppressClick = false; }, 400); }
  function cancelPress() { if (press) clearTimeout(press.timer); press = null; }

  function bindGrid() {
    var g = el.grid;
    var startPress = function (x, y, id) {
      cancelPress();
      press = { x: x, y: y, timer: setTimeout(function () { press = null; longPressed = true; CD.details.open(id); }, 550) };
    };
    g.addEventListener('touchstart', function (e) {
      if (S.editing) return;
      var node = U.closest(e.target, '.tile');
      if (!node || U.closest(e.target, '.w-btn')) return;
      startPress(e.touches[0].clientX, e.touches[0].clientY, node.getAttribute('data-id'));
    }, false);
    g.addEventListener('touchmove', function (e) {
      if (press && Math.abs(e.touches[0].clientX - press.x) + Math.abs(e.touches[0].clientY - press.y) > 10) cancelPress();
    }, false);
    g.addEventListener('touchend', function () {
      cancelPress();
      if (longPressed) { longPressed = false; suppress(); }
    }, false);
    g.addEventListener('contextmenu', function (e) {
      var node = U.closest(e.target, '.tile');
      if (!node || S.editing) return;
      e.preventDefault();
      cancelPress();
      if (!longPressed) CD.details.open(node.getAttribute('data-id'));
    }, false);
    g.addEventListener('click', function (e) {
      if (suppressClick) { suppressClick = false; return; }
      if (CD.edit.handleClick(e)) return;
      var node = U.closest(e.target, '.tile');
      if (!node) return;
      var id = node.getAttribute('data-id');
      var btn = U.closest(e.target, '[data-sp]');
      if (btn) return app.spotify(app.findTile(id), btn.getAttribute('data-sp'));
      app.primaryAction(id);
    }, false);
    g.addEventListener('keydown', function (e) {
      var node = U.closest(e.target, '.tile');
      if (!node || e.target !== node) return;
      if (S.editing) return CD.edit.keydown(e, node.getAttribute('data-id'));
      if (e.keyCode === 13 || e.keyCode === 32) {
        e.preventDefault();
        if (e.shiftKey) CD.details.open(node.getAttribute('data-id'));
        else app.primaryAction(node.getAttribute('data-id'));
      }
    }, false);
  }

  // ================================================================ boot
  app.loadMe = function () {
    return U.api('GET', '/api/me').then(function (me) {
      S.me = me;
      if (me.settings && typeof me.settings.decimalComma === 'boolean') U.settings.decimalComma = me.settings.decimalComma;
      if (!me.user) return null;
      return U.api('GET', '/api/dashboards').then(function (list) {
        S.dashboards.length = 0;
        U.each(list, function (d) { S.dashboards.push(d); });
      });
    });
  };

  function boot() {
    el.bar = U.$('#bar');
    el.grid = U.$('#grid');
    el.screen = U.$('#screen');
    el.empty = U.$('#empty');
    el.notice = U.$('#notice');
    el.menu = U.$('#menu');
    el.toast = U.$('#toast');
    el.modal = U.$('#modal');
    app.el = el;
    if ('ontouchstart' in window) document.documentElement.className += ' touch';

    U.on(el.bar, 'click', '[data-cmd]', function (e, b) { commands[b.getAttribute('data-cmd')](b); });
    U.on(el.menu, 'click', '.menu-item', function (e, b) {
      app.closeMenu();
      var go = b.getAttribute('data-go');
      if (go) return app.go(go, false);
      var c = b.getAttribute('data-mcmd');
      if (c === 'new') CD.edit.newDashboard({});
      if (c === 'settings') location.hash = '#/settings';
      if (c === 'dashboards') location.hash = '#/dashboards';
    });
    document.addEventListener('mousedown', function (e) {
      if (el.menu.style.display !== 'none' && !el.menu.contains(e.target) && !U.closest(e.target, '[data-cmd=menu]')) app.closeMenu();
    }, false);
    document.addEventListener('touchstart', function (e) {
      if (el.menu.style.display !== 'none' && !el.menu.contains(e.target) && !U.closest(e.target, '[data-cmd=menu]')) app.closeMenu();
    }, false);
    document.addEventListener('keydown', function (e) {
      if (e.keyCode !== 27) return;
      if (CD.modal.current) return CD.modal.current('cancel');
      if (el.menu.style.display !== 'none') return app.closeMenu();
      if (CD.sheet) CD.sheet.close();
    }, false);
    el.empty.addEventListener('click', function (e) {
      if (U.closest(e.target, 'button')) { CD.edit.enter(); CD.edit.openAdd({}); }
    }, false);
    U.on(el.screen, 'click', '[data-go]', function (e, b) { app.go(b.getAttribute('data-go')); });

    // Kiosk: hold the top-right corner for 2 s to show the controls again.
    var kioskTimer = null;
    var corner = U.$('#kiosk-exit');
    var cornerDown = function () { kioskTimer = setTimeout(function () { S.device.kiosk = false; app.saveDevice(); app.renderBar(); app.toast('Kiosk mode off on this device'); }, 2000); };
    var cornerUp = function () { clearTimeout(kioskTimer); };
    corner.addEventListener('touchstart', cornerDown, false);
    corner.addEventListener('mousedown', cornerDown, false);
    corner.addEventListener('touchend', cornerUp, false);
    corner.addEventListener('mouseup', cornerUp, false);

    bindGrid();
    CD.details.bind();
    CD.edit.bind();
    window.addEventListener('hashchange', app.route, false);
    var lastW = 0;
    var onResize = U.debounce(function () {
      if (el.grid.clientWidth !== lastW || (app.dash() && app.dash().fit)) { lastW = el.grid.clientWidth; app.layout(); }
    }, 120);
    window.addEventListener('resize', onResize, false);
    window.addEventListener('orientationchange', onResize, false);

    // Old iPads freeze timers while asleep; restart the long-polls when the page wakes.
    var lastTick = Date.now();
    setInterval(function () {
      var now = Date.now();
      if (now - lastTick > 30000) { CD.live.kick(); app.refreshWidgets(true); }
      lastTick = now;
      app.tickClock();
    }, 5000);
    setInterval(function () { if (!S.editing) app.refreshWidgets(); }, 15000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { CD.live.kick(); app.refreshWidgets(); }
    }, false);

    U.loadIcons('/icons.svg?v=' + (CD.version)).then(function () {
      return app.loadMe();
    }).then(app.route, function (e) {
      el.screen.style.display = '';
      el.screen.innerHTML = '<div class="screen narrow"><h1>Ctrl- is not reachable</h1><p class="muted">' + U.esc(e.message) + '</p><button class="btn primary" type="button" id="retry">Try again</button></div>';
      U.$('#retry').addEventListener('click', function () { location.reload(); }, false);
    });
  }

  // Called by the last script (screens.js) once every module is loaded.
  CD.boot = boot;
})();
