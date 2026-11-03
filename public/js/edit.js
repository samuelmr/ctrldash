/*
 * Edit mode: drag to move, drag the corner to resize, tap to configure, add/remove tiles,
 * dashboard settings. Edits stay local until "Done" (one save), "Cancel" restores.
 * Touch: hold a tile ~0.2 s to lift it, so a quick swipe still scrolls the page.
 */
(function () {
  'use strict';
  var U = CD.u;
  var L = CD.layout;
  var S = CD.state;
  var app = CD.app;
  var E = CD.edit = {};

  var MAX_ROWSPAN = 8;
  var SIZE_PRESETS = [[1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [3, 2], [4, 2], [4, 3]];
  var TILE_ICONS = ['lightbulb', 'floor_lamp', 'light_group', 'outlet', 'power_settings_new', 'tv', 'speaker', 'local_laundry_service',
    'dishwasher_gen', 'kitchen', 'local_cafe', 'mode_fan', 'heat_pump', 'thermostat', 'device_thermostat', 'humidity_percentage',
    'water_drop', 'air', 'door_front', 'door_open', 'window', 'garage', 'lock', 'sensors', 'person', 'family_restroom', 'pets', 'bolt',
    'euro', 'eco', 'yard', 'deck', 'bed', 'weekend', 'bathtub', 'hot_tub', 'sauna', 'shield', 'directions_car', 'timer', 'bedtime',
    'home', 'flight', 'star', 'music_note', 'mail', 'chat', 'calendar_month', 'open_in_new'];
  var DASH_ICONS = ['home', 'weekend', 'kitchen', 'bed', 'bathtub', 'sauna', 'bolt', 'thermostat', 'lightbulb', 'yard', 'garage',
    'shield', 'child_care', 'deck', 'cottage', 'grid_view'];
  var HUES = [0, 30, 46, 85, 141, 160, 200, 228, 265, 330];
  var APP_URLS = [['', 'Nothing'], ['message://', 'Apple Mail'], ['googlegmail://', 'Gmail app'], ['https://mail.google.com/', 'Gmail (web)'],
    ['ms-outlook://', 'Outlook app'], ['whatsapp://', 'WhatsApp'], ['sms:', 'Messages']];

  E.chrome = '<button class="t-del" type="button" tabindex="-1" aria-label="Remove tile">' + U.icon('close') + '</button><span class="t-resize" aria-hidden="true"></span>';

  // ================================================================ enter / finish
  E.enter = function () {
    if (S.editing) return;
    var d = app.dash();
    if (!d) return;
    S.snapshot = U.clone(d);
    S.editing = true;
    app.closeMenu();
    app.render();
  };

  E.finish = function (commit) {
    if (!S.editing) return;
    var d = app.dash();
    if (!commit && S.snapshot) {
      var i = S.dashboards.indexOf(d);
      if (i >= 0) S.dashboards[i] = S.snapshot;
    } else if (d) {
      app.saveDashboard(d, true);
    }
    S.snapshot = null;
    S.editing = false;
    S.selectedId = null;
    CD.sheet.close();
    app.render();
    app.toast(commit ? 'Dashboard saved' : 'Changes discarded');
  };

  // ================================================================ cells (empty grid slots)
  E.renderCells = function () {
    var grid = app.el.grid;
    var M = app.M;
    var cells = U.$('.cells', grid);
    if (!S.editing || !M || M.flowMode) { if (cells) grid.removeChild(cells); return; }
    if (!cells) {
      cells = document.createElement('div');
      cells.className = 'cells';
      grid.insertBefore(cells, grid.firstChild);
    }
    var key = [M.cols, M.rows, M.cw.toFixed(1), M.ch.toFixed(1)].join();
    if (cells.getAttribute('data-key') === key) return;
    cells.setAttribute('data-key', key);
    var html = '';
    for (var y = 0; y < M.rows; y++) {
      for (var x = 0; x < M.cols; x++) {
        var p = app.px({ x: x, y: y, w: 1, h: 1 });
        html += '<div class="cell" data-x="' + x + '" data-y="' + y + '" style="left:' + p.left + 'px;top:' + p.top + 'px;width:' + p.width + 'px;height:' + p.height + 'px">' + U.icon('add') + '</div>';
      }
    }
    cells.innerHTML = html;
  };

  // ================================================================ drag & resize
  var drag = null;
  var placeholder = null;
  var suppressClick = false;

  E.isDragging = function (id) { return !!drag && drag.started && drag.id === id; };

  function point(e) {
    var t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    return t ? { x: t.clientX, y: t.clientY } : { x: e.clientX, y: e.clientY };
  }

  function begin(e) {
    if (!S.editing || !app.M || app.M.flowMode) return;
    if (e.type === 'mousedown' && e.button !== 0) return;
    var node = U.closest(e.target, '.tile');
    if (!node || U.closest(e.target, '.t-del')) return;
    var id = node.getAttribute('data-id');
    var t = app.findTile(id);
    if (!t) return;
    var p = point(e);
    var r = node.getBoundingClientRect();
    var resize = !!U.closest(e.target, '.t-resize');
    var touch = e.type === 'touchstart';
    drag = {
      id: id, node: node, mode: resize ? 'resize' : 'move', sx: p.x, sy: p.y, ox: p.x - r.left, oy: p.y - r.top, rw: r.width, rh: r.height,
      base: app.dash().tiles.map(L.rectOf), start: L.rectOf(t), rect: L.rectOf(t), started: false, touch: touch, armed: !touch || resize
    };
    if (touch && resize) e.preventDefault();
    if (!drag.armed) {
      drag.timer = setTimeout(function () {
        if (drag && !drag.started) { drag.armed = true; node.className += ' lifted'; }
      }, 220);
    }
  }

  function move(e) {
    if (!drag) return;
    var p = point(e);
    var dist = Math.abs(p.x - drag.sx) + Math.abs(p.y - drag.sy);
    if (!drag.armed) {
      if (dist > 10) cancel(); // moved before the hold completed: it's a scroll
      return;
    }
    if (drag.touch) e.preventDefault();
    var M = app.M;
    if (!drag.started) {
      if (dist < 6) return;
      drag.started = true;
      drag.node.className = drag.node.className.replace(' lifted', '') + ' dragging';
      app.el.grid.className += ' is-dragging';
      placeholder = placeholder || document.createElement('div');
      placeholder.className = 'placeholder';
      app.el.grid.appendChild(placeholder);
      app.place(placeholder, drag.rect);
    }
    var g = app.el.grid.getBoundingClientRect();
    var stepX = M.cw + M.gap;
    var stepY = M.ch + M.gap;
    var s = drag.start;
    var rect;
    if (drag.mode === 'move') {
      var left = p.x - g.left - drag.ox;
      var top = p.y - g.top - drag.oy;
      drag.node.style.left = left + 'px';
      drag.node.style.top = top + 'px';
      rect = { x: U.clamp(Math.round(left / stepX), 0, M.cols - s.w), y: Math.max(0, Math.round(top / stepY)), w: s.w, h: s.h };
    } else {
      var pos = app.px(s);
      var width = Math.max(M.cw * 0.5, p.x - g.left - pos.left + (drag.rw - drag.ox));
      var height = Math.max(M.ch * 0.5, p.y - g.top - pos.top + (drag.rh - drag.oy));
      drag.node.style.width = width + 'px';
      drag.node.style.height = height + 'px';
      rect = { x: s.x, y: s.y, w: U.clamp(Math.round((width + M.gap) / stepX), 1, M.cols - s.x), h: U.clamp(Math.round((height + M.gap) / stepY), 1, MAX_ROWSPAN) };
    }
    if (!L.same(rect, drag.rect)) {
      drag.rect = rect;
      app.override = L.resolve(drag.base, drag.id, rect);
      app.layout();
      app.place(placeholder, rect);
    }
    if (p.y > window.innerHeight - 50) window.scrollBy(0, 14);
    else if (p.y < 90) window.scrollBy(0, -14);
  }

  function cancel() {
    if (!drag) return;
    clearTimeout(drag.timer);
    drag.node.className = drag.node.className.replace(' lifted', '');
    drag = null;
  }

  function end() {
    if (!drag) return;
    var d = drag;
    clearTimeout(d.timer);
    drag = null;
    d.node.className = d.node.className.replace(' lifted', '').replace(' dragging', '');
    if (!d.started) return; // a tap: the click handler opens the config
    suppressClick = true;
    setTimeout(function () { suppressClick = false; }, 300);
    app.el.grid.className = app.el.grid.className.replace(' is-dragging', '');
    if (placeholder && placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
    if (app.override) {
      applyRects(app.override);
      app.override = null;
    }
    app.layout();
    var t = app.findTile(d.id);
    if (t) app.paint(t);
  }

  function applyRects(rects) {
    var byId = {};
    U.each(rects, function (r) { byId[r.id] = r; });
    U.each(app.dash().tiles, function (t) {
      var r = byId[t.id];
      if (r) { t.x = r.x; t.y = r.y; t.w = r.w; t.h = r.h; }
    });
  }
  E.applyRects = applyRects;

  // Returns true when edit mode handled the click.
  E.handleClick = function (e) {
    if (!S.editing) return false;
    if (suppressClick) { suppressClick = false; return true; }
    var cell = U.closest(e.target, '.cell');
    if (cell) { E.openAdd({ at: { x: +cell.getAttribute('data-x'), y: +cell.getAttribute('data-y') } }); return true; }
    var node = U.closest(e.target, '.tile');
    if (!node) return true;
    if (U.closest(e.target, '.t-del')) E.removeTile(node.getAttribute('data-id'));
    else E.openConfig(node.getAttribute('data-id'));
    return true;
  };

  E.keydown = function (e, id) {
    var dirs = { 37: [-1, 0], 38: [0, -1], 39: [1, 0], 40: [0, 1] };
    var t = app.findTile(id);
    if (dirs[e.keyCode] && !app.M.flowMode) {
      e.preventDefault();
      var dx = dirs[e.keyCode][0], dy = dirs[e.keyCode][1];
      var r = e.shiftKey
        ? { x: t.x, y: t.y, w: U.clamp(t.w + dx, 1, app.M.cols - t.x), h: U.clamp(t.h + dy, 1, MAX_ROWSPAN) }
        : { x: U.clamp(t.x + dx, 0, app.M.cols - t.w), y: Math.max(0, t.y + dy), w: t.w, h: t.h };
      applyRects(L.resolve(app.dash().tiles.map(L.rectOf), id, r));
      app.layout();
      app.paint(t);
    } else if (e.keyCode === 13) {
      e.preventDefault();
      E.openConfig(id);
    } else if (e.keyCode === 46 || e.keyCode === 8) {
      e.preventDefault();
      E.removeTile(id);
    }
  };

  E.bind = function () {
    var g = app.el.grid;
    g.addEventListener('mousedown', begin, false);
    g.addEventListener('touchstart', begin, U.activeListener);
    document.addEventListener('mousemove', move, false);
    document.addEventListener('touchmove', move, U.activeListener);
    document.addEventListener('mouseup', end, false);
    document.addEventListener('touchend', end, false);
    document.addEventListener('touchcancel', function () { if (drag && !drag.started) cancel(); else end(); }, false);

    var sheet = U.$('#sheet');
    U.on(sheet, 'click', '[data-cfg]', function (e, b) { if (b.tagName === 'BUTTON') onCfgClick(b); });
    U.on(sheet, 'click', '[data-add]', function (e, b) { if (b.tagName === 'BUTTON') onAddClick(b); });
    sheet.addEventListener('change', function (e) {
      var t = e.target;
      if (t.getAttribute && t.getAttribute('data-cfg') && t.type !== 'text' && t.type !== 'url') onCfgChange(t);
    }, false);
    sheet.addEventListener('input', function (e) {
      var t = e.target;
      if (!t.getAttribute) return;
      if (t.getAttribute('data-cfg') && (t.type === 'text' || t.type === 'url' || t.tagName === 'TEXTAREA')) onCfgText(t);
      if (t.getAttribute('data-add') === 'search') { CD.sheet.view.q = t.value; U.$('.add-list', sheet).innerHTML = deviceListHTML(t.value); }
    }, false);
  };

  // ================================================================ remove
  E.removeTile = function (id) {
    var d = app.dash();
    var i = -1;
    U.each(d.tiles, function (t, j) { if (t.id === id) i = j; });
    if (i < 0) return;
    var t = d.tiles.splice(i, 1)[0];
    if (CD.sheet.view && CD.sheet.view.tileId === id) CD.sheet.close();
    if (S.selectedId === id) S.selectedId = null;
    app.render();
    app.toast('Tile removed', 'Undo', function () {
      if (app.dash() !== d) return;
      d.tiles.splice(i, 0, t);
      applyRects(L.resolve(d.tiles.map(L.rectOf), t.id, L.rectOf(t)));
      app.render();
    });
  };

  // ================================================================ tile configuration
  E.openConfig = function (id) {
    var prev = S.selectedId;
    S.selectedId = id;
    if (prev && prev !== id && app.findTile(prev)) app.paint(app.findTile(prev));
    var t = app.findTile(id);
    if (!t) return;
    app.paint(t);
    CD.sheet.view = { mode: 'config', tileId: id, onClose: function () {
      var sel = S.selectedId;
      S.selectedId = null;
      if (sel && app.findTile(sel)) app.paint(app.findTile(sel));
    } };
    renderConfig();
  };

  function renderConfig() {
    var t = app.findTile(CD.sheet.view.tileId);
    if (!t) return CD.sheet.close();
    var type = CD.tileTypes[t.type];
    var fields = CONFIG[t.type] ? CONFIG[t.type](t) : '';
    // Widgets with their own body have no icon to pick.
    var withIcon = ['device', 'link', 'scene', 'mode', 'weblink', 'mail'].indexOf(t.type) >= 0;
    var common = sizeField(t) + (withIcon ? iconField(t) : '') + colorField(t);
    CD.sheet.open(type.name + ' tile', previewHTML(t) + fields + common + removeField(), { keepScroll: true, clear: true });
  }
  E.renderConfig = renderConfig;

  function previewHTML(t) {
    var gap = 10;
    var unit = Math.min(130, (330 - gap * (t.w - 1)) / t.w, (260 - gap * (t.h - 1)) / t.h);
    var W = Math.round(t.w * unit + gap * (t.w - 1));
    var H = Math.round(t.h * unit + gap * (t.h - 1));
    var out = CD.renderTile(t, CD.ctx, { w: t.w, h: t.h });
    var min = Math.min(W, H);
    var cls = out.cls + (min < 120 ? ' sz-small' : '') + (W / H >= 1.8 ? ' sz-wide' : '') + (H / W >= 1.8 ? ' sz-tall' : '') + (min >= 250 ? ' sz-big' : '') + (W >= 220 ? ' sz-sub' : '');
    return '<div class="preview" aria-hidden="true"><div class="' + cls + '" style="--h:' + out.hue + ';width:' + W + 'px;height:' + H + 'px;font-size:' + U.clamp(Math.round(min * 0.105), 11, 24) + 'px">' + out.html + '</div></div>';
  }
  function updatePreview() {
    var box = U.$('.preview', CD.sheet.body());
    var t = CD.sheet.view && app.findTile(CD.sheet.view.tileId);
    if (box && t) box.outerHTML = previewHTML(t);
  }
  E.updatePreview = updatePreview;

  function field(label, inner, hint) {
    return '<section class="field"><div class="field-label">' + label + (hint ? ' <span class="hint">' + hint + '</span>' : '') + '</div>' + inner + '</section>';
  }
  function textField(label, key, value, placeholder, hint, type) {
    return '<section class="field"><label class="field-label" for="cfg-' + key + '">' + label + '</label>' +
      '<input type="' + (type || 'text') + '" id="cfg-' + key + '" data-cfg="' + key + '" value="' + U.esc(value || '') + '" placeholder="' + U.esc(placeholder || '') + '" autocomplete="off" autocapitalize="off">' +
      (hint ? '<span class="hint">' + hint + '</span>' : '') + '</section>';
  }
  function select(key, options, value) {
    return '<select data-cfg="' + key + '">' + options.map(function (o) {
      return '<option value="' + U.esc(o[0]) + '"' + (String(o[0]) === String(value === undefined || value === null ? '' : value) ? ' selected' : '') + '>' + U.esc(o[1]) + '</option>';
    }).join('') + '</select>';
  }
  function sizeField(t) {
    var cols = app.dash().columns;
    return field('Size', '<div class="seg">' + SIZE_PRESETS.filter(function (s) { return s[0] <= cols; }).map(function (s) {
      return '<button type="button" data-cfg="size" data-w="' + s[0] + '" data-h="' + s[1] + '" aria-pressed="' + (t.w === s[0] && t.h === s[1]) + '">' + s[0] + '×' + s[1] + '</button>';
    }).join('') + '</div><span class="hint">Or drag the tile\'s corner on the dashboard.</span>');
  }
  function iconField(t) {
    var auto = CD.renderTile(U.extend({}, t, { icon: undefined }), CD.ctx).model.icon;
    return field('Icon', '<div class="icon-grid"><button type="button" class="auto" data-cfg="icon" data-v="" aria-pressed="' + !t.icon + '">' + U.icon(auto) + 'Auto</button>' +
      TILE_ICONS.map(function (ic) {
        return '<button type="button" data-cfg="icon" data-v="' + ic + '" aria-pressed="' + (t.icon === ic) + '" title="' + ic + '">' + U.icon(ic) + '</button>';
      }).join('') + '</div>');
  }
  function colorField(t) {
    return field('Colour', '<div class="swatches"><button type="button" class="swatch auto" data-cfg="hue" data-v="" aria-pressed="' + (t.hue === undefined || t.hue === null) + '" aria-label="Automatic colour"></button>' +
      HUES.map(function (h) {
        return '<button type="button" class="swatch" style="background:hsl(' + h + ',85%,58%)" data-cfg="hue" data-v="' + h + '" aria-pressed="' + (t.hue === h) + '" aria-label="Hue ' + h + '"></button>';
      }).join('') + '</div>');
  }
  function removeField() {
    return '<section class="field"><button class="btn danger block" type="button" data-cfg="remove">' + U.icon('delete') + 'Remove tile</button></section>';
  }
  function locationOptions() {
    return app.locationsOfMe().map(function (l) { return [l.locationId, l.name]; });
  }
  function integrationOptions(type, current) {
    var list = U.values((S.me && S.me.integrations) || []).filter(function (i) { return i.type === type; });
    var opts = [['', list.length ? 'Choose…' : 'None yet']].concat(list.map(function (i) { return [i.id, i.name]; }));
    return select('integrationId', opts, current || '');
  }

  function refRow(type, name, ref, checked, dev, disabled) {
    var entry = CD.entryOf(dev, ref);
    var a = CD.read(dev, ref);
    var f = CD.formatRef(dev, ref);
    var r = CD.splitRef(ref);
    return '<label class="opt"><input type="' + type + '" name="' + name + '" value="' + U.esc(ref) + '" data-cfg="' + name + '"' + (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + '>' +
      U.icon(entry.icon(a && a.value, dev)) +
      '<span class="opt-main">' + U.esc(entry.label) + '<small>' + U.esc((r.comp !== 'main' ? r.comp + ' · ' : '') + r.cap) + '</small></span>' +
      '<span class="opt-val">' + U.esc(f.value + (f.unit ? ' ' + f.unit : '')) + '</span></label>';
  }

  var CONFIG = {
    device: function (t) {
      var dev = CD.ctx.device(t.locationId, t.deviceId);
      if (!dev) return '<p class="muted">This device is not available' + (CD.ctx.location(t.locationId) ? '' : ' (its location is not connected)') + '.</p>';
      var refs = CD.refsOf(dev);
      var prim = CD.primaryRef(t, dev);
      var sec = t.secondary || [];
      var auto = app.tapBehaviour(U.extend({}, t, { tap: undefined }));
      var autoLabel = auto.kind === 'toggle' ? 'Automatic – ' + (CD.entryOf(dev, auto.ref).toggleLabel || 'toggle') : 'Automatic – show details';
      var tapOpts = [['auto', autoLabel]];
      if (!(CD.entryOf(dev, prim).toggle) && CD.findRef(dev, 'switch', CD.splitRef(prim).comp)) tapOpts.push(['toggle', 'Turn the switch on / off']);
      tapOpts.push(['details', 'Show device details'], ['none', 'Do nothing']);
      var others = refs.filter(function (r) { return r !== prim; });
      return '<section class="field"><div class="field-label">Device</div><div class="device-row"><span class="dev-ic">' + U.icon(CD.deviceIcon(dev)) + '</span>' +
        '<div><div class="dev-name">' + U.esc(dev.label) + '</div><div class="dev-sub">' + U.esc([dev.room, dev.model].filter(Boolean).join(' · ')) + '</div></div>' +
        '<button class="btn small" type="button" data-cfg="change-device">Change</button></div></section>' +
        textField('Label', 'label', t.label, CD.defaultLabel(dev, prim)) +
        field('Main value', '<div class="opt-list">' + refs.map(function (r) { return refRow('radio', 'primary', r, r === prim, dev); }).join('') + '</div>', 'Sets the big value, icon, colour and what a tap does.') +
        field('Also show', '<div class="opt-list">' + (others.length ? others.map(function (r) {
          return refRow('checkbox', 'secondary', r, sec.indexOf(r) >= 0, dev, sec.indexOf(r) < 0 && sec.length >= 3);
        }).join('') : '<div class="opt-empty">Nothing else to show.</div>') + '</div>', 'Up to 3 · visible when the tile is wide enough.') +
        field('When tapped', select('tap', tapOpts, t.tap || 'auto') + '<span class="hint">Long-press always opens the device details.</span>');
    },
    link: function (t) {
      var others = S.dashboards.filter(function (d) { return d.id !== S.currentId; });
      var target = U.find(S.dashboards, function (d) { return d.id === t.target; });
      return field('Opens dashboard', (others.length ? select('target', (target ? [] : [['', 'Missing dashboard']]).concat(others.map(function (d) { return [d.id, d.name]; })), t.target) : '<p class="muted">No other dashboards yet.</p>') +
        '<button class="btn small mt" type="button" data-cfg="new-dash">' + U.icon('add') + 'New dashboard…</button>') +
        textField('Label', 'label', t.label, target ? target.name : '') +
        '<section class="field"><label class="check"><input type="checkbox" data-cfg="summary"' + (t.summary !== false ? ' checked' : '') + '><span><b>Show live summary</b><br><small>Lights on, alerts and warnings from the linked dashboard. Turns red if something there needs attention.</small></span></label></section>';
    },
    clock: function () { return '<p class="muted">Shows the time and date of this device.</p>'; },
    text: function (t) {
      return textField('Text', 'text', t.text, 'Heading') + field('Style', select('style', [['heading', 'Heading (transparent)'], ['note', 'Note (on a tile)']], t.style || 'heading'));
    },
    weather: function (t) {
      var custom = typeof t.lat === 'number';
      return textField('Label', 'label', t.label, 'Current conditions') +
        field('Location', select('weatherLoc', locationOptions().concat([['custom', 'Custom coordinates…']]), custom ? 'custom' : (t.locationId || '')) +
          (custom ? '<div class="row2">' + '<input type="text" inputmode="decimal" data-cfg="lat" value="' + t.lat + '" aria-label="Latitude"><input type="text" inputmode="decimal" data-cfg="lon" value="' + t.lon + '" aria-label="Longitude"></div>' : ''),
          'Defaults to the SmartThings location\'s position.') +
        '<p class="hint">2×1 shows the next hours, 2×2 and taller add a daily forecast. Tap for the full forecast.</p>';
    },
    calendar: function (t) {
      return field('Calendar', integrationOptions('calendar', t.integrationId) + '<button class="btn small mt" type="button" data-cfg="add-integration" data-type="calendar">' + U.icon('add') + 'Add a calendar…</button>') +
        textField('Label', 'label', t.label, 'Calendar') +
        textField('Open when tapped', 'url', t.url, 'calshow:// or https://calendar.google.com', 'Optional. <code>calshow://</code> opens the iOS Calendar app.', 'url');
    },
    mail: function (t) {
      var integration = U.find((S.me && S.me.integrations) || [], function (i) { return i.id === t.integrationId; });
      var preset = U.find(APP_URLS, function (a) { return a[0] === (t.url || ''); });
      return field('Account', integrationOptions('mail', t.integrationId) + '<button class="btn small mt" type="button" data-cfg="add-integration" data-type="mail">' + U.icon('add') + 'Add a mail account…</button>',
        'Counts unread messages over IMAP every minute.') +
        textField('Label', 'label', t.label, integration ? integration.name : 'Mail') +
        field('Open when tapped', select('urlPreset', APP_URLS.concat(preset ? [] : [['custom', 'Custom address']]), preset ? preset[0] : 'custom') +
          textField('', 'url', t.url, 'app:// or https://…', 'Any web address or app link, e.g. <code>whatsapp://</code>.', 'url'));
    },
    spotify: function (t) {
      var has = U.find((S.me && S.me.integrations) || [], function (i) { return i.type === 'spotify'; });
      var info = S.me && S.me.spotifyConfigured
        ? (has ? '' : '<p class="hint">Connect Spotify in Settings to control playback. Without it the tile opens Spotify.</p>')
        : '<p class="hint">Playback control needs a Spotify app on the server. For now the tile opens Spotify.</p>';
      return (has ? field('Spotify account', integrationOptions('spotify', t.integrationId)) : '') + info +
        textField('Playlist, album or track', 'uri', t.uri, 'https://open.spotify.com/playlist/…', 'Paste a Spotify link or URI. Tapping the tile plays it when nothing is playing.') +
        (t.integrationId ? field('Play on', select('spotifyDevice', [['', 'The active device']].concat((E.spotifyDevices || []).map(function (d) { return [d.id, d.name + ' (' + d.type + ')']; })), t.spotifyDevice || '') +
          '<button class="btn small mt" type="button" data-cfg="spotify-devices">' + U.icon('refresh') + 'Find speakers</button>') : '') +
        textField('Label', 'label', t.label, 'Spotify');
    },
    scene: function (t) {
      var loc = CD.ctx.location(t.locationId);
      var scenes = (loc && loc.scenes) || [];
      return field('Scene', select('sceneId', scenes.map(function (s) { return [s.sceneId, s.name]; }), t.sceneId)) +
        textField('Label', 'label', t.label, '');
    },
    mode: function (t) {
      return field('Location', select('locationId', locationOptions(), t.locationId)) + textField('Label', 'label', t.label, 'Mode') +
        '<p class="hint">Shows the current mode (Home / Away / Night). Tap it to change the mode.</p>';
    },
    weblink: function (t) {
      return textField('Address', 'url', t.url, 'https://… or an app link', 'Web pages open in a new tab; app links (e.g. <code>spotify:</code>, <code>whatsapp://</code>) open the app.', 'url') +
        textField('Label', 'label', t.label, '');
    }
  };

  function current() { return CD.sheet.view && app.findTile(CD.sheet.view.tileId); }
  function changed(t, full) {
    app.paint(t);
    app.refreshWidgets();
    if (full) renderConfig(); else updatePreview();
  }

  function onCfgText(input) {
    var t = current();
    if (!t) return;
    var k = input.getAttribute('data-cfg');
    var v = input.value.trim();
    if (k === 'lat' || k === 'lon') {
      var n = parseFloat(v.replace(',', '.'));
      if (isFinite(n)) t[k] = n;
    } else if (k === 'uri') {
      var m = /open\.spotify\.com\/(?:intl-[a-z]+\/)?(playlist|album|track|artist|show|episode)\/([A-Za-z0-9]+)/.exec(v);
      t.uri = m ? 'spotify:' + m[1] + ':' + m[2] : v;
      if (!t.uri) delete t.uri;
    } else if (v) t[k] = v;
    else delete t[k];
    changed(t, false);
  }

  function onCfgChange(input) {
    var t = current();
    if (!t) return;
    var k = input.getAttribute('data-cfg');
    var dev = t.type === 'device' && CD.ctx.device(t.locationId, t.deviceId);
    switch (k) {
      case 'primary':
        t.primary = input.value;
        t.secondary = (t.secondary || []).filter(function (r) { return r !== input.value; });
        break;
      case 'secondary': {
        var s = (t.secondary || []).filter(function (r) { return r !== input.value; });
        if (input.checked) s.push(input.value);
        t.secondary = s.slice(0, 3);
        break;
      }
      case 'tap':
        if (input.value === 'auto') delete t.tap; else t.tap = input.value;
        break;
      case 'summary': t.summary = input.checked; break;
      case 'weatherLoc':
        if (input.value === 'custom') {
          var c = CD.ctx.defaultCoords(t.locationId) || { lat: 60.17, lon: 24.94 };
          t.lat = c.lat; t.lon = c.lon;
        } else {
          delete t.lat; delete t.lon;
          t.locationId = input.value;
        }
        break;
      case 'urlPreset':
        if (input.value !== 'custom') { if (input.value) t.url = input.value; else delete t.url; }
        break;
      default:
        if (input.value === '') delete t[k]; else t[k] = input.value;
    }
    if (k === 'locationId' || k === 'sceneId') CD.live.sync(app.neededLocations());
    void dev;
    changed(t, true);
  }

  function onCfgClick(b) {
    var t = current();
    if (!t) return;
    var k = b.getAttribute('data-cfg');
    switch (k) {
      case 'size': {
        var d = app.dash();
        var w = +b.getAttribute('data-w');
        var h = +b.getAttribute('data-h');
        applyRects(L.resolve(d.tiles.map(L.rectOf), t.id, { x: Math.min(t.x, d.columns - w), y: t.y, w: w, h: h }));
        app.layout();
        break;
      }
      case 'icon': if (b.getAttribute('data-v')) t.icon = b.getAttribute('data-v'); else delete t.icon; break;
      case 'hue': if (b.getAttribute('data-v') !== '') t.hue = +b.getAttribute('data-v'); else delete t.hue; break;
      case 'remove': return E.removeTile(t.id);
      case 'change-device':
        CD.sheet.view = { mode: 'pick', tileId: t.id, q: '', onClose: CD.sheet.view.onClose };
        return renderAdd();
      case 'new-dash':
        return E.newDashboard({ backTo: S.currentId, onCreate: function (nd) { t.target = nd.id; changed(t, true); } });
      case 'add-integration':
        return CD.screens.integrationForm(b.getAttribute('data-type'), function (integration) { t.integrationId = integration.id; changed(t, true); });
      case 'spotify-devices':
        return U.api('GET', '/api/widgets/spotify/' + encodeURIComponent(t.integrationId) + '/devices').then(function (list) {
          E.spotifyDevices = list;
          if (!list.length) app.toast('No Spotify devices found. Open Spotify on a speaker or phone first.');
          renderConfig();
        }, function (e) { app.toast(e.message); });
      default: return;
    }
    changed(t, true);
  }

  // ================================================================ add tile
  E.openAdd = function (opts) {
    if (!S.editing) E.enter();
    CD.sheet.view = { mode: 'add', tab: opts.tab || 'device', q: '', at: opts.at || null };
    U.each(app.locationsOfMe(), function (l) { E.ensureLocation(l.locationId); });
    renderAdd();
  };

  // One-shot load of a location's devices (for pickers), without a long-poll loop.
  E.ensureLocation = function (locId) {
    var loc = S.locations[locId];
    if (loc && loc.loaded) return;
    U.api('GET', '/api/locations/' + encodeURIComponent(locId) + '/state?since=0').then(function (data) {
      var L0 = S.locations[locId] || (S.locations[locId] = { loaded: false, epoch: '', version: 0, devices: {} });
      if (L0.loaded) return;
      CD.live.apply(L0, data);
      if (CD.sheet.view && (CD.sheet.view.mode === 'add' || CD.sheet.view.mode === 'pick')) renderAdd();
    }, function () { /* shown as not connected */ });
  };

  function renderAdd() {
    var v = CD.sheet.view;
    var picking = v.mode === 'pick';
    var tabs = picking ? '' : '<div class="seg tabs">' + [['device', 'Devices', 'sensors'], ['scene', 'Scenes', 'play_circle'], ['widget', 'Widgets', 'widgets'], ['link', 'Links', 'link']].map(function (x) {
      return '<button type="button" data-add="tab" data-v="' + x[0] + '" aria-pressed="' + (v.tab === x[0]) + '">' + U.icon(x[2]) + x[1] + '</button>';
    }).join('') + '</div>';
    var body;
    if (picking || v.tab === 'device') {
      body = '<input type="search" data-add="search" placeholder="Search devices, rooms or capabilities" aria-label="Search devices" value="' + U.esc(v.q) + '" autocomplete="off">' +
        '<div class="add-list">' + deviceListHTML(v.q) + '</div>';
    } else if (v.tab === 'scene') body = sceneListHTML();
    else if (v.tab === 'widget') body = widgetListHTML();
    else body = linkListHTML();
    var title = picking ? 'Change device' : v.at ? 'Add tile at column ' + (v.at.x + 1) + ', row ' + (v.at.y + 1) : 'Add tile';
    CD.sheet.open(title, tabs + body, { keepScroll: false });
  }
  E.renderAdd = renderAdd;

  function noLocations() {
    return '<div class="empty-small"><p>No SmartThings locations connected yet.</p><a class="btn primary" href="#/settings">' + U.icon('link') + 'Connect a location</a></div>';
  }

  function deviceListHTML(q) {
    var locs = app.locationsOfMe();
    if (!locs.length) return noLocations();
    var needle = (q || '').trim().toLowerCase();
    var onDash = {};
    U.each(app.dash().tiles, function (t) { if (t.deviceId) onDash[t.deviceId] = true; });
    var html = '';
    var any = false;
    U.each(locs, function (l) {
      var loc = S.locations[l.locationId];
      if (locs.length > 1) html += '<h3 class="loc-h">' + U.esc(l.name) + '</h3>';
      if (!loc || !loc.loaded) { html += '<p class="muted small">Loading…</p>'; return; }
      var byRoom = {};
      U.each(U.values(loc.devices), function (dev) {
        var caps = U.unique(CD.refsOf(dev).map(function (r) { return CD.entryOf(dev, r).label; }));
        if (!caps.length) return;
        var hay = [dev.label, dev.room, dev.model, dev.category].concat(caps).join(' ').toLowerCase();
        if (needle && hay.indexOf(needle) < 0) return;
        var room = dev.room || 'No room';
        (byRoom[room] = byRoom[room] || []).push({ dev: dev, caps: caps });
      });
      U.each(Object.keys(byRoom).sort(), function (room) {
        any = true;
        html += '<h4 class="room-h">' + U.esc(room) + '</h4>';
        U.each(byRoom[room].sort(function (a, b) { return a.dev.label < b.dev.label ? -1 : 1; }), function (x) {
          html += '<button type="button" class="pick" data-add="device" data-loc="' + U.esc(l.locationId) + '" data-id="' + U.esc(x.dev.deviceId) + '">' +
            '<span class="dev-ic">' + U.icon(CD.deviceIcon(x.dev)) + '</span><span class="pick-main">' + U.esc(x.dev.label) + '<small>' + U.esc(x.caps.join(' · ')) + '</small></span>' +
            (onDash[x.dev.deviceId] ? '<span class="pill">On dashboard</span>' : '') + (x.dev.online ? '' : '<span class="pill">Offline</span>') +
            U.icon(CD.sheet.view.mode === 'pick' ? 'chevron_right' : 'add', 'add-ic') + '</button>';
        });
      });
    });
    if (!any && needle) html += '<p class="muted">No devices match “' + U.esc(q) + '”.</p>';
    return html;
  }

  function sceneListHTML() {
    var locs = app.locationsOfMe();
    if (!locs.length) return noLocations();
    var html = '<p class="muted small">A scene tile runs a SmartThings scene with one tap.</p>';
    U.each(locs, function (l) {
      var loc = S.locations[l.locationId];
      html += '<h3 class="loc-h">' + U.esc(l.name) + '</h3>';
      if (!loc || !loc.loaded) { html += '<p class="muted small">Loading…</p>'; return; }
      if (!loc.scenes.length) html += '<p class="muted small">No scenes.</p>';
      U.each(loc.scenes, function (s) {
        html += '<button type="button" class="pick" data-add="scene" data-loc="' + U.esc(l.locationId) + '" data-id="' + U.esc(s.sceneId) + '"><span class="dev-ic">' + U.icon('play_circle') + '</span>' +
          '<span class="pick-main">' + U.esc(s.name) + '</span>' + U.icon('add', 'add-ic') + '</button>';
      });
      if (loc.modes && loc.modes.length) {
        html += '<button type="button" class="pick" data-add="mode" data-loc="' + U.esc(l.locationId) + '"><span class="dev-ic">' + U.icon('home') + '</span>' +
          '<span class="pick-main">Location mode<small>' + U.esc(loc.modes.map(function (m) { return m.label; }).join(' · ')) + '</small></span>' + U.icon('add', 'add-ic') + '</button>';
      }
    });
    return html;
  }

  var WIDGETS = [
    ['clock', 'Time and date'], ['weather', 'Current weather and forecast (Open-Meteo)'], ['calendar', 'Upcoming events from an iCal address'],
    ['mail', 'Unread email count; tap opens your mail or messaging app'], ['spotify', 'Now playing, play / pause, start a playlist'],
    ['weblink', 'Open a web page or an app'], ['text', 'A heading or a note']
  ];
  function widgetListHTML() {
    return WIDGETS.map(function (w) {
      var type = CD.tileTypes[w[0]];
      return '<button type="button" class="pick" data-add="widget" data-id="' + w[0] + '"><span class="dev-ic">' + U.icon(type.icon) + '</span>' +
        '<span class="pick-main">' + U.esc(type.name) + '<small>' + U.esc(w[1]) + '</small></span>' + U.icon('add', 'add-ic') + '</button>';
    }).join('');
  }

  function linkListHTML() {
    var others = S.dashboards.filter(function (d) { return d.id !== S.currentId; });
    return '<p class="muted small">A link tile opens another dashboard and can show a live summary of it.</p>' +
      others.map(function (d) {
        return '<button type="button" class="pick" data-add="link" data-id="' + U.esc(d.id) + '"><span class="dev-ic">' + U.icon(d.icon) + '</span>' +
          '<span class="pick-main">' + U.esc(d.name) + '<small>' + d.tiles.length + ' tiles</small></span>' + U.icon('add', 'add-ic') + '</button>';
      }).join('') +
      '<button type="button" class="pick" data-add="new-dash"><span class="dev-ic">' + U.icon('add') + '</span><span class="pick-main">New dashboard…<small>Create it, link to it from here and add a link back</small></span></button>';
  }

  E.deviceTile = function (locId, dev) {
    var primary = CD.defaultPrimary(dev);
    var secondary = CD.defaultSecondary(dev, primary);
    // deviceLabel keeps the name visible if the device or its location is missing later (e.g. in a shared copy).
    return { type: 'device', locationId: locId, deviceId: dev.deviceId, deviceLabel: dev.label, primary: primary, secondary: secondary, w: secondary.length ? 2 : 1, h: 1 };
  };

  function onAddClick(b) {
    var v = CD.sheet.view;
    var k = b.getAttribute('data-add');
    var loc = b.getAttribute('data-loc');
    var id = b.getAttribute('data-id');
    if (k === 'tab') { v.tab = b.getAttribute('data-v'); return renderAdd(); }
    if (k === 'device') {
      var dev = CD.ctx.device(loc, id);
      if (v.mode === 'pick') {
        var t = app.findTile(v.tileId);
        var nt = E.deviceTile(loc, dev);
        t.locationId = loc; t.deviceId = dev.deviceId; t.deviceLabel = dev.label; t.primary = nt.primary; t.secondary = nt.secondary;
        delete t.label; delete t.icon;
        CD.live.sync(app.neededLocations());
        return E.openConfig(t.id);
      }
      return E.addTile(E.deviceTile(loc, dev));
    }
    if (k === 'scene') return E.addTile({ type: 'scene', locationId: loc, sceneId: id, w: 1, h: 1 });
    if (k === 'mode') return E.addTile({ type: 'mode', locationId: loc, w: 1, h: 1 });
    if (k === 'link') return E.addTile({ type: 'link', target: id, w: 2, h: 1 });
    if (k === 'new-dash') return E.newDashboard({ backTo: S.currentId, onCreate: function (nd) { E.addTile({ type: 'link', target: nd.id, w: 2, h: 1 }); } });
    if (k === 'widget') {
      var type = CD.tileTypes[id];
      var tile = { type: id, w: type.size[0], h: type.size[1] };
      var first = app.locationsOfMe()[0];
      if (id === 'weather' && first) tile.locationId = first.locationId;
      if (id === 'text') tile.text = 'Heading';
      if (id === 'calendar' || id === 'mail' || id === 'spotify') {
        var integ = U.find((S.me && S.me.integrations) || [], function (i) { return i.type === id; });
        if (integ) tile.integrationId = integ.id;
      }
      return E.addTile(tile);
    }
  }

  E.addTile = function (t) {
    var d = app.dash();
    var at = CD.sheet.view && CD.sheet.view.at;
    t.id = U.uid('t');
    t.w = Math.min(t.w, d.columns);
    var rects = d.tiles.map(L.rectOf);
    var pos = null;
    if (at) {
      var r = { x: Math.min(at.x, d.columns - t.w), y: at.y, w: t.w, h: t.h };
      var free = true;
      U.each(rects, function (o) { if (L.overlaps(o, r)) free = false; });
      if (free) pos = r;
    }
    pos = pos || L.firstFree(rects, t.w, t.h, d.columns);
    t.x = pos.x;
    t.y = pos.y;
    d.tiles.push(t);
    app.render();
    E.openConfig(t.id);
    var node = app.tileEls[t.id];
    if (node && node.scrollIntoView) node.scrollIntoView(false);
  };

  // ================================================================ dashboard settings
  function dashFormHTML(d, isNew) {
    return '<label class="field-label" for="df-name">Name</label><input type="text" id="df-name" name="name" maxlength="60" value="' + U.esc(d.name) + '" placeholder="e.g. Sauna">' +
      '<div class="field-label mt">Icon</div><div class="icon-grid">' + DASH_ICONS.map(function (ic) {
        return '<label class="icon-opt"><input type="radio" name="icon" value="' + ic + '"' + (ic === d.icon ? ' checked' : '') + '><span>' + U.icon(ic) + '</span></label>';
      }).join('') + '</div>' +
      '<label class="field-label mt" for="df-cols">Columns <output id="df-cols-out">' + d.columns + '</output></label>' +
      '<input type="range" id="df-cols" name="columns" min="3" max="12" value="' + d.columns + '">' +
      '<p class="hint">Phones and narrow windows flow tiles into fewer columns automatically.</p>' +
      '<label class="check mt"><input type="checkbox" name="fit"' + (d.fit ? ' checked' : '') + '><span><b>Fit to screen height</b><br><small>Stretch rows so the whole dashboard fits without scrolling – good for wall-mounted iPads.</small></span></label>' +
      '<label class="field-label mt" for="df-theme">Theme</label><select id="df-theme" name="theme">' +
      [['auto', 'Follow the device'], ['light', 'Light'], ['dark', 'Dark']].map(function (o) { return '<option value="' + o[0] + '"' + ((d.theme || 'auto') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
      (isNew ? '' : '<p class="hint">Sharing, ordering and deleting are under <a href="#/dashboards">All dashboards</a>.</p>');
  }
  function readDashForm(d, form) {
    var name = form.elements.name.value.trim();
    d.name = name || d.name || 'Dashboard';
    var icon = U.find(U.$$('input[name=icon]', form), function (i) { return i.checked; });
    d.icon = icon ? icon.value : (d.icon || 'grid_view');
    d.columns = +form.elements.columns.value;
    d.fit = form.elements.fit.checked;
    d.theme = form.elements.theme.value === 'auto' ? undefined : form.elements.theme.value;
  }
  function bindCols(form) {
    var r = form.elements.columns;
    r.addEventListener('input', function () { U.$('#df-cols-out', form).textContent = r.value; }, false);
  }

  E.dashboardSettings = function () {
    var d = app.dash();
    CD.modal.open({
      title: 'Dashboard settings', body: dashFormHTML(d, false), onOpen: bindCols,
      buttons: [{ label: 'Save', value: 'ok', cls: 'primary', submit: true }, { label: 'Cancel', value: 'cancel', cls: 'ghost' }],
      onClose: function (v, form) {
        if (v !== 'ok') return;
        readDashForm(d, form);
        L.fitToColumns(d.tiles, d.columns);
        app.render();
      }
    });
  };

  E.newDashboard = function (opts) {
    CD.modal.open({
      title: 'New dashboard', body: dashFormHTML({ name: '', icon: 'grid_view', columns: 6, fit: false }, true), onOpen: bindCols,
      buttons: [{ label: 'Create', value: 'ok', cls: 'primary', submit: true }, { label: 'Cancel', value: 'cancel', cls: 'ghost' }],
      validate: function (form) { return form.elements.name.value.trim() ? null : 'Give the dashboard a name.'; },
      onClose: function (v, form) {
        if (v !== 'ok') return;
        var d = { id: '', name: '', icon: 'grid_view', columns: 6, fit: false, tiles: [] };
        readDashForm(d, form);
        var id = U.slug(d.name);
        var n = 2;
        var base = id;
        while (U.find(S.dashboards, function (x) { return x.id === id; })) id = base + '-' + n++;
        d.id = id;
        if (opts.backTo) {
          d.tiles.push({ id: U.uid('t'), type: 'link', target: opts.backTo, x: 0, y: 0, w: 1, h: 1, summary: false });
        }
        S.dashboards.push(d);
        app.saveDashboard(d, true);
        app.toast('Created “' + d.name + '”');
        if (opts.onCreate) return opts.onCreate(d);
        S.editAfterRoute = true;
        app.go(d.id, false);
      }
    });
  };
})();
