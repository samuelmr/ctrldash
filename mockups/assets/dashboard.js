/*
 * Ctrl- dashboard mock-up: grid layout, edit mode (drag / resize / configure),
 * device details, link tiles and a fake SmartThings round-trip.
 * Dashboards persist in localStorage; device state is simulated in memory.
 */
(function () {
  'use strict';
  const CD = window.CD;
  const STORE_KEY = 'ctrldash-mockup-v1';
  const FLOW_MIN_CELL = 88; // narrower cells than this switch the grid to automatic flow
  const MAX_ROWSPAN = 6;
  const SIZE_PRESETS = [[1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [3, 2], [4, 2]];
  const TILE_ICONS = ['lightbulb', 'floor_lamp', 'outlet', 'power_settings_new', 'tv', 'speaker', 'local_laundry_service', 'local_cafe',
    'kitchen', 'mode_fan', 'heat_pump', 'device_thermostat', 'humidity_percentage', 'water_drop', 'air', 'co2', 'door_front',
    'window', 'garage', 'lock', 'sensors', 'person', 'pets', 'bolt', 'eco', 'yard', 'bed', 'weekend', 'shield', 'star'];
  const DASH_ICONS = ['home', 'weekend', 'kitchen', 'bed', 'bathtub', 'bolt', 'yard', 'garage', 'shield', 'child_care', 'deck', 'grid_view'];
  const HUES = [0, 30, 46, 85, 160, 200, 228, 265, 330];

  const $ = (s, r = document) => r.querySelector(s);
  const esc = CD.esc;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const grid = $('#grid');
  const bar = $('#bar');
  const sheet = $('#sheet');
  const sheetBody = $('.sheet-body', sheet);
  const scrim = $('#scrim');
  const menu = $('#menu');
  const dialog = $('#dialog');
  const toastEl = $('#toast');
  const emptyEl = $('#empty');
  const noticeEl = $('#notice');

  const state = {
    dashboards: load(),
    devices: clone(CD.mockDevices),
    currentId: null,
    editing: false,
    snapshot: null, // copy of the dashboard when edit mode started (for Cancel)
    navStack: [], // dashboards visited through link tiles (for the back button)
    pending: new Set(), // deviceIds with a command in flight
    selectedId: null, // tile being configured
    editAfterRoute: false,
  };

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* storage unavailable or corrupt */ }
    return clone(CD.mockDashboards);
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state.dashboards)); } catch (e) { /* storage unavailable */ }
  }

  const dash = () => state.dashboards.find((d) => d.id === state.currentId) || state.dashboards[0];
  const findTile = (id) => dash().tiles.find((t) => t.id === id);
  const uid = (prefix) => prefix + '-' + Math.random().toString(36).slice(2, 8);

  /* ================= layout maths ================= */

  const rectOf = (t) => ({ id: t.id, x: t.x, y: t.y, w: t.w, h: t.h });
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const sameRect = (a, b) => a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

  // Push `others` down (in reading order) until none overlaps anything already placed.
  function settle(placed, others) {
    others.sort((a, b) => a.y - b.y || a.x - b.x).forEach((t) => {
      while (placed.some((p) => overlaps(p, t))) t.y++;
      placed.push(t);
    });
  }

  // Move/resize tile `id` to `rect`. Dropping onto a single same-size tile swaps
  // the two; anything else in the way is pushed down.
  function resolveLayout(rects, id, rect) {
    const out = rects.map((r) => Object.assign({}, r));
    const moved = out.find((r) => r.id === id);
    const orig = Object.assign({}, moved);
    Object.assign(moved, { x: rect.x, y: rect.y, w: rect.w, h: rect.h });
    const hits = out.filter((r) => r !== moved && overlaps(r, moved));
    if (hits.length === 1 && hits[0].w === orig.w && hits[0].h === orig.h && rect.w === orig.w && rect.h === orig.h) {
      const other = hits[0];
      const spot = { x: orig.x, y: orig.y, w: other.w, h: other.h };
      if (!overlaps(spot, moved) && !out.some((r) => r !== other && r !== moved && overlaps(r, spot))) {
        Object.assign(other, { x: orig.x, y: orig.y });
        return out;
      }
    }
    settle([moved], out.filter((r) => r !== moved));
    return out;
  }

  function firstFree(rects, w, h, cols) {
    w = Math.min(w, cols);
    for (let y = 0; ; y++) {
      for (let x = 0; x + w <= cols; x++) {
        const r = { x, y, w, h };
        if (!rects.some((o) => overlaps(o, r))) return r;
      }
    }
  }

  // Narrow screens: keep reading order, pack into fewer columns.
  function flow(rects, cols) {
    const out = [];
    rects.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach((r) => {
      out.push(Object.assign({ id: r.id }, firstFree(out, r.w, r.h, cols)));
    });
    return out;
  }

  function applyRects(rects) {
    const byId = new Map(rects.map((r) => [r.id, r]));
    for (const t of dash().tiles) {
      const r = byId.get(t.id);
      if (r) Object.assign(t, { x: r.x, y: r.y, w: r.w, h: r.h });
    }
  }

  function fitTilesToColumns(d) {
    const rects = d.tiles.map((t) => {
      const w = Math.min(t.w, d.columns);
      return { id: t.id, x: Math.min(t.x, d.columns - w), y: t.y, w, h: t.h };
    });
    settle([], rects);
    const byId = new Map(rects.map((r) => [r.id, r]));
    d.tiles.forEach((t) => Object.assign(t, byId.get(t.id)));
  }

  /* ================= rendering ================= */

  let M = null; // current metrics
  let override = null; // preview layout while dragging
  const tileEls = new Map();
  const placeholder = document.createElement('div');
  placeholder.className = 'placeholder';
  placeholder.hidden = true;
  grid.appendChild(placeholder);

  function measure() {
    const d = dash();
    const W = grid.clientWidth || 1;
    const gap = W < 600 ? 8 : 12;
    let cols = d.columns;
    let cw = (W - gap * (cols - 1)) / cols;
    const flowMode = cw < FLOW_MIN_CELL;
    if (flowMode) {
      cols = clamp(Math.floor((W + gap) / (FLOW_MIN_CELL + 12 + gap)), 2, d.columns);
      cw = (W - gap * (cols - 1)) / cols;
    }
    const base = override || d.tiles.map(rectOf);
    const rects = flowMode ? flow(base, cols) : base;
    const used = rects.reduce((m, r) => Math.max(m, r.y + r.h), 0);
    const editRows = state.editing && !flowMode;
    let ch = cw;
    if (d.fit && !flowMode) {
      const top = grid.getBoundingClientRect().top + window.scrollY;
      const n = Math.max(1, used + (editRows ? 1 : 0));
      ch = clamp((window.innerHeight - top - 24 - gap * (n - 1)) / n, 64, cw * 1.25);
    }
    const rows = Math.max(1, used + (editRows ? (d.fit ? 1 : 2) : 0));
    M = { W, gap, cols, cw, ch, flowMode, rows, rects: new Map(rects.map((r) => [r.id, r])) };
  }

  const px = (r) => ({
    left: r.x * (M.cw + M.gap),
    top: r.y * (M.ch + M.gap),
    width: r.w * M.cw + (r.w - 1) * M.gap,
    height: r.h * M.ch + (r.h - 1) * M.gap,
  });
  function place(el, r) {
    const p = px(r);
    el.style.left = p.left + 'px';
    el.style.top = p.top + 'px';
    el.style.width = p.width + 'px';
    el.style.height = p.height + 'px';
  }

  function layout() {
    measure();
    grid.style.height = M.rows * (M.ch + M.gap) - M.gap + 'px';
    grid.classList.toggle('flow', M.flowMode);
    for (const [id, el] of tileEls) {
      if (drag && drag.started && drag.id === id) continue;
      const r = M.rects.get(id);
      if (r) place(el, r);
    }
    renderCells();
    noticeEl.hidden = !(state.editing && M.flowMode);
  }

  function renderCells() {
    let cells = $('.cells', grid);
    if (!state.editing || M.flowMode) {
      if (cells) cells.remove();
      return;
    }
    if (!cells) {
      cells = document.createElement('div');
      cells.className = 'cells';
      grid.prepend(cells);
    }
    const key = [M.cols, M.rows, M.cw.toFixed(1), M.ch.toFixed(1)].join();
    if (cells.dataset.key === key) return;
    cells.dataset.key = key;
    let html = '';
    for (let y = 0; y < M.rows; y++) {
      for (let x = 0; x < M.cols; x++) {
        const p = px({ x, y, w: 1, h: 1 });
        html += `<div class="cell" data-x="${x}" data-y="${y}" title="Add a tile here" style="left:${p.left}px;top:${p.top}px;width:${p.width}px;height:${p.height}px"><span class="ms">add</span></div>`;
      }
    }
    cells.innerHTML = html;
  }

  const EDIT_CHROME = '<button class="t-del" type="button" tabindex="-1" aria-label="Remove tile"><span class="ms">close</span></button><span class="t-resize" aria-hidden="true"></span>';

  function render() {
    const d = dash();
    document.title = d.name + ' · Ctrl-';
    renderBar();
    grid.classList.toggle('editing', state.editing);
    tileEls.forEach((el) => el.remove());
    tileEls.clear();
    for (const t of d.tiles) {
      const el = document.createElement('div');
      el.dataset.id = t.id;
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      grid.appendChild(el);
      tileEls.set(t.id, el);
      paint(t);
    }
    emptyEl.hidden = d.tiles.length > 0;
    layout();
  }

  function paint(t) {
    const el = tileEls.get(t.id);
    if (!el) return;
    const m = CD.tileModel(t, state);
    const pending = t.deviceId && state.pending.has(t.deviceId);
    el.className = CD.tileClasses(m) +
      (pending ? ' pending' : '') +
      (state.selectedId === t.id ? ' selected' : '') +
      (drag && drag.started && drag.id === t.id ? ' dragging' : '');
    el.style.setProperty('--h', m.hue);
    const prev = el.dataset.v;
    const now = m.value + m.unit;
    el.innerHTML = CD.tileInner(m) + (state.editing ? EDIT_CHROME : '');
    if (prev !== undefined && prev !== now && !state.editing) {
      const v = $('.t-value', el);
      if (v) v.classList.add('flash');
    }
    el.dataset.v = now;
    el.setAttribute('aria-label', m.link ? `Open ${m.value} (${m.label})` : `${m.label}: ${m.value}${m.unit ? ' ' + m.unit : ''}`);
  }

  function refresh(devId) {
    for (const t of dash().tiles) if (t.type === 'link' || t.deviceId === devId) paint(t);
    if (!sheetView) return;
    const t = findTile(sheetView.tileId);
    if (sheetView.mode === 'details' && t && t.deviceId === devId && !rangeActive) renderDetails();
    if (sheetView.mode === 'config') updatePreview();
  }

  /* ================= top bar ================= */

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  function tickClock() {
    const c = $('#clock');
    if (!c) return;
    const d = new Date();
    c.innerHTML = `${timeFmt.format(d)}<small>${dateFmt.format(d)}</small>`;
  }

  function renderBar() {
    const d = dash();
    bar.classList.toggle('editing', state.editing);
    if (state.editing) {
      bar.innerHTML = `
        <div class="bar-title"><span class="ms">edit_square</span><span class="name"><span class="txt">Editing </span><b>${esc(d.name)}</b></span></div>
        <div class="spacer"></div>
        <span class="edit-hint">Drag to move · drag corner to resize · tap to configure</span>
        <button class="btn" type="button" data-cmd="add"><span class="ms">add</span><span class="lbl">Add tile</span></button>
        <button class="btn" type="button" data-cmd="settings" aria-label="Dashboard settings"><span class="ms">tune</span><span class="lbl">Dashboard</span></button>
        <button class="btn ghost" type="button" data-cmd="cancel">Cancel</button>
        <button class="btn primary" type="button" data-cmd="done"><span class="ms">check</span>Done</button>`;
      return;
    }
    const showBack = state.navStack.length > 0 || d.id !== state.dashboards[0].id;
    bar.innerHTML = `
      ${showBack ? '<button class="icon-btn" type="button" data-cmd="back" aria-label="Back"><span class="ms">arrow_back</span></button>' : ''}
      <button class="dash-btn" type="button" data-cmd="menu" aria-haspopup="menu" aria-expanded="false">
        <span class="ms">${esc(d.icon)}</span><span class="name">${esc(d.name)}</span><span class="ms caret">expand_more</span>
      </button>
      <div class="spacer"></div>
      <div class="clock" id="clock"></div>
      <button class="icon-btn" type="button" data-cmd="theme" aria-label="Theme: ${CD.theme.get()}" title="Theme: ${CD.theme.get()}"><span class="ms">${CD.theme.icons[CD.theme.get()]}</span></button>
      <button class="btn" type="button" data-cmd="edit"><span class="ms">edit</span><span class="lbl">Edit</span></button>`;
    tickClock();
  }

  const commands = {
    back: () => (state.navStack.length ? history.back() : goTo(state.dashboards[0].id, false)),
    menu: (b) => toggleMenu(b),
    theme: () => { CD.theme.cycle(); renderBar(); },
    edit: () => enterEdit(),
    add: () => openAdd({}),
    settings: () => dashboardSettings(),
    cancel: () => finishEdit(false),
    done: () => finishEdit(true),
  };
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b) commands[b.dataset.cmd](b);
  });

  /* ================= navigation ================= */

  function goTo(id, viaLink) {
    if (!state.dashboards.some((d) => d.id === id)) return toast('That dashboard no longer exists');
    if (viaLink) state.navStack.push(state.currentId);
    location.hash = '#/' + id;
  }

  function route() {
    const m = location.hash.match(/^#\/([\w-]+)/);
    const d = (m && state.dashboards.find((x) => x.id === m[1])) || state.dashboards[0];
    if (state.editing && d.id !== state.currentId) finishEdit(true);
    if (state.navStack[state.navStack.length - 1] === d.id) state.navStack.pop(); // came back
    state.currentId = d.id;
    closeSheet();
    closeMenu();
    render();
    window.scrollTo(0, 0);
    if (state.editAfterRoute) {
      state.editAfterRoute = false;
      enterEdit();
    }
  }
  window.addEventListener('hashchange', route);

  /* ================= edit mode ================= */

  function enterEdit() {
    if (state.editing) return;
    state.snapshot = clone(dash());
    state.editing = true;
    closeMenu();
    render();
  }

  function finishEdit(commit) {
    if (!state.editing) return;
    if (!commit && state.snapshot) {
      const i = state.dashboards.findIndex((d) => d.id === state.snapshot.id);
      if (i >= 0) state.dashboards[i] = state.snapshot;
    }
    state.snapshot = null;
    state.editing = false;
    state.selectedId = null;
    closeSheet();
    save();
    render();
    toast(commit ? 'Dashboard saved' : 'Changes discarded');
  }

  /* ================= pointer: tap, long-press, drag, resize ================= */

  let drag = null;
  let press = null;
  let longPressed = false;
  let suppressClick = false;
  function suppressNextClick() {
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 80);
  }
  function cancelPress() {
    if (press) clearTimeout(press.timer);
    press = null;
  }

  grid.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tile');
    if (!el || e.button !== 0) return;
    const id = el.dataset.id;
    if (!state.editing) {
      press = {
        x: e.clientX, y: e.clientY,
        timer: setTimeout(() => { press = null; longPressed = true; openDetails(id); }, 520),
      };
      return;
    }
    if (e.target.closest('.t-del') || M.flowMode) return;
    const t = findTile(id);
    if (!t) return;
    const r = el.getBoundingClientRect();
    drag = {
      id, el, pid: e.pointerId,
      mode: e.target.closest('.t-resize') ? 'resize' : 'move',
      sx: e.clientX, sy: e.clientY,
      ox: e.clientX - r.left, oy: e.clientY - r.top, rw: r.width, rh: r.height,
      base: dash().tiles.map(rectOf), start: rectOf(t), rect: rectOf(t),
      started: false,
    };
    el.setPointerCapture(e.pointerId);
  });

  grid.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress();
    if (!drag || e.pointerId !== drag.pid) return;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
      drag.started = true;
      drag.el.classList.add('dragging');
      grid.classList.add('is-dragging');
      placeholder.hidden = false;
      place(placeholder, drag.rect);
    }
    const g = grid.getBoundingClientRect();
    const stepX = M.cw + M.gap;
    const stepY = M.ch + M.gap;
    const s = drag.start;
    let rect;
    if (drag.mode === 'move') {
      const left = e.clientX - g.left - drag.ox;
      const top = e.clientY - g.top - drag.oy;
      drag.el.style.left = left + 'px';
      drag.el.style.top = top + 'px';
      rect = { x: clamp(Math.round(left / stepX), 0, M.cols - s.w), y: Math.max(0, Math.round(top / stepY)), w: s.w, h: s.h };
    } else {
      const p = px(s);
      const width = Math.max(M.cw * 0.5, e.clientX - g.left - p.left + (drag.rw - drag.ox));
      const height = Math.max(M.ch * 0.5, e.clientY - g.top - p.top + (drag.rh - drag.oy));
      drag.el.style.width = width + 'px';
      drag.el.style.height = height + 'px';
      rect = {
        x: s.x, y: s.y,
        w: clamp(Math.round((width + M.gap) / stepX), 1, M.cols - s.x),
        h: clamp(Math.round((height + M.gap) / stepY), 1, MAX_ROWSPAN),
      };
    }
    if (!sameRect(rect, drag.rect)) {
      drag.rect = rect;
      override = resolveLayout(drag.base, drag.id, rect);
      layout();
      place(placeholder, rect);
    }
    if (e.clientY > window.innerHeight - 50) window.scrollBy(0, 14);
    else if (e.clientY < 90) window.scrollBy(0, -14);
  });

  function endPointer(e) {
    cancelPress();
    if (longPressed) {
      longPressed = false;
      suppressNextClick();
    }
    if (!drag || e.pointerId !== drag.pid) return;
    const d = drag;
    drag = null;
    if (!d.started) return; // a plain tap: the click handler opens the config
    suppressNextClick();
    d.el.classList.remove('dragging');
    grid.classList.remove('is-dragging');
    placeholder.hidden = true;
    if (override) {
      applyRects(override);
      override = null;
      save();
    }
    layout();
  }
  grid.addEventListener('pointerup', endPointer);
  grid.addEventListener('pointercancel', endPointer);

  grid.addEventListener('click', (e) => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const cell = e.target.closest('.cell');
    if (cell) return openAdd({ at: { x: +cell.dataset.x, y: +cell.dataset.y } });
    const el = e.target.closest('.tile');
    if (!el) return;
    const id = el.dataset.id;
    if (state.editing) {
      if (e.target.closest('.t-del')) removeTile(id);
      else openConfig(id);
      return;
    }
    primaryAction(id);
  });

  grid.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.tile');
    if (!el || state.editing) return;
    e.preventDefault();
    cancelPress();
    openDetails(el.dataset.id);
  });

  // Keyboard: Enter/Space = tap, Shift+Enter = details. In edit mode arrows move,
  // Shift+arrows resize, Enter configures, Delete removes.
  grid.addEventListener('keydown', (e) => {
    const el = e.target.closest('.tile');
    if (!el || e.target !== el) return;
    const id = el.dataset.id;
    if (!state.editing) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (e.shiftKey) openDetails(id);
        else primaryAction(id);
      }
      return;
    }
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (dirs[e.key] && !M.flowMode) {
      e.preventDefault();
      const [dx, dy] = dirs[e.key];
      const t = findTile(id);
      const r = e.shiftKey
        ? { x: t.x, y: t.y, w: clamp(t.w + dx, 1, M.cols - t.x), h: clamp(t.h + dy, 1, MAX_ROWSPAN) }
        : { x: clamp(t.x + dx, 0, M.cols - t.w), y: Math.max(0, t.y + dy), w: t.w, h: t.h };
      applyRects(resolveLayout(dash().tiles.map(rectOf), id, r));
      save();
      layout();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openConfig(id);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeTile(id);
    }
  });

  /* ================= actions ================= */

  function tapBehaviour(t) {
    if (t.type === 'link') return { kind: 'navigate' };
    const dev = state.devices[t.deviceId];
    if (!dev) return { kind: 'none' };
    const comp = t.componentId || 'main';
    const caps = CD.capsOf(dev, comp);
    const prim = caps.includes(t.primary) ? t.primary : CD.defaultPrimary(dev, comp);
    const mode = t.tap || 'auto';
    if (mode === 'none') return { kind: 'none' };
    if (mode === 'details') return { kind: 'details' };
    if (CD.caps[prim].toggle) return { kind: 'toggle', comp, cap: prim };
    if (mode === 'toggle' && caps.includes('switch')) return { kind: 'toggle', comp, cap: 'switch' };
    return { kind: 'details' };
  }

  function primaryAction(id) {
    const t = findTile(id);
    if (!t) return;
    const b = tapBehaviour(t);
    if (b.kind === 'navigate') return goTo(t.target, true);
    if (b.kind === 'details') return openDetails(id);
    if (b.kind !== 'toggle') return;
    const dev = state.devices[t.deviceId];
    if (dev.online === false) return toast(`${dev.label} is offline`);
    const cur = CD.read(dev, b.comp, b.cap);
    command(dev, b.comp, b.cap, CD.caps[b.cap].toggle(cur && cur.value));
  }

  // Simulates sending a command to SmartThings and receiving the device event back.
  function command(dev, comp, capId, value, confirmed) {
    const cap = CD.caps[capId];
    const ask = !confirmed && cap.confirm && cap.confirm(value, dev);
    if (ask) return confirmDialog(ask.title, ask.text, ask.ok, () => command(dev, comp, capId, value, true));
    state.pending.add(dev.deviceId);
    refresh(dev.deviceId);
    setTimeout(() => {
      applyState(dev, comp, capId, value);
      state.pending.delete(dev.deviceId);
      refresh(dev.deviceId);
    }, 350 + Math.random() * 450);
  }

  function setAttr(c, capId, attr, value) {
    if (!c[capId]) return;
    const a = c[capId][attr] || (c[capId][attr] = {});
    a.value = value;
    a.timestamp = new Date().toISOString();
  }

  // Applies a command plus the side effects a real device would report.
  function applyState(dev, comp, capId, value) {
    const c = dev.components[comp];
    setAttr(c, capId, CD.caps[capId].attr, value);
    const level = () => (c.switchLevel ? c.switchLevel.level.value : 100);
    if (capId === 'switch') {
      if (value === 'on' && c.switchLevel && !c.switchLevel.level.value) setAttr(c, 'switchLevel', 'level', 100);
      if (c.powerMeter) setAttr(c, 'powerMeter', 'power', value === 'on' ? Math.round(((dev.watts || 10) * level()) / 100) : 0);
      if (c.thermostatMode) setAttr(c, 'thermostatMode', 'thermostatMode', value === 'on' ? 'heat' : 'off');
    }
    if (capId === 'switchLevel' && c.switch) {
      setAttr(c, 'switch', 'switch', value > 0 ? 'on' : 'off');
      if (c.powerMeter) setAttr(c, 'powerMeter', 'power', Math.round(((dev.watts || 10) * value) / 100));
    }
    if (capId === 'thermostatMode' && c.switch) setAttr(c, 'switch', 'switch', value === 'off' ? 'off' : 'on');
    if (capId === 'windowShade') setAttr(c, 'windowShadeLevel', 'shadeLevel', value === 'open' ? 100 : 0);
    if (capId === 'windowShadeLevel') setAttr(c, 'windowShade', 'windowShade', value === 0 ? 'closed' : value === 100 ? 'open' : 'partially open');
  }

  function removeTile(id) {
    const d = dash();
    const i = d.tiles.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = d.tiles.splice(i, 1);
    if (sheetView && sheetView.tileId === id) closeSheet();
    if (state.selectedId === id) state.selectedId = null;
    save();
    render();
    toast('Tile removed', 'Undo', () => {
      if (dash() !== d) return;
      d.tiles.splice(i, 0, t);
      applyRects(resolveLayout(d.tiles.map(rectOf), t.id, rectOf(t)));
      save();
      render();
    });
  }

  /* ================= side sheet ================= */

  let sheetView = null; // { mode: 'config' | 'details' | 'add' | 'pick', tileId, ... }
  let rangeActive = false;

  function showSheet(heading, html, opts) {
    opts = opts || {};
    const wasOpen = sheet.classList.contains('open');
    const keep = opts.keepScroll && wasOpen ? sheetBody.scrollTop : 0;
    $('.sheet-title', sheet).textContent = heading;
    sheetBody.innerHTML = html;
    sheetBody.scrollTop = keep;
    scrim.classList.toggle('clear', !!opts.clearScrim);
    if (!wasOpen) {
      sheet.classList.add('open');
      sheet.setAttribute('aria-hidden', 'false');
      scrim.hidden = false;
      requestAnimationFrame(() => scrim.classList.add('show'));
      sheet.focus({ preventScroll: true });
    }
  }

  function closeSheet() {
    const sel = state.selectedId;
    sheetView = null;
    state.selectedId = null;
    if (sel) {
      const t = findTile(sel);
      if (t) paint(t);
    }
    if (!sheet.classList.contains('open')) return;
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
    scrim.classList.remove('show');
    scrim.hidden = true;
  }
  scrim.addEventListener('click', closeSheet);

  /* ---------- tile configuration ---------- */

  function openConfig(id) {
    const prev = state.selectedId;
    state.selectedId = id;
    if (prev && prev !== id) {
      const p = findTile(prev);
      if (p) paint(p);
    }
    const t = findTile(id);
    if (!t) return;
    paint(t);
    sheetView = { mode: 'config', tileId: id };
    renderConfig();
  }

  function renderConfig() {
    const t = findTile(sheetView.tileId);
    if (!t) return closeSheet();
    const html = previewHTML(t) + (t.type === 'link' ? linkConfigHTML(t) : deviceConfigHTML(t));
    showSheet(t.type === 'link' ? 'Link tile' : 'Device tile', html, { keepScroll: true, clearScrim: true });
  }

  function previewHTML(t) {
    const m = CD.tileModel(t, state);
    const gap = 10;
    const unit = Math.min(130, (330 - gap * (t.w - 1)) / t.w, (260 - gap * (t.h - 1)) / t.h);
    const W = t.w * unit + gap * (t.w - 1);
    const H = t.h * unit + gap * (t.h - 1);
    return `<div class="preview" aria-hidden="true"><div class="${CD.tileClasses(m)}" style="--h:${m.hue};width:${W}px;height:${H}px">${CD.tileInner(m)}</div></div>`;
  }
  function updatePreview() {
    const box = $('.preview', sheet);
    const t = sheetView && findTile(sheetView.tileId);
    if (box && t) box.outerHTML = previewHTML(t);
  }

  function optRow(type, name, capId, checked, dev, comp, disabled) {
    const cap = CD.caps[capId];
    const a = CD.read(dev, comp, capId);
    const f = CD.format(capId, a);
    return `<label class="opt">
        <input type="${type}" name="${name}" value="${capId}" data-cfg="${name}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        <span class="ms">${esc(cap.icon(a && a.value, dev))}</span>
        <span class="opt-main">${esc(cap.label)}<small>${capId}</small></span>
        <span class="opt-val">${esc(f.value)}${f.unit ? ' ' + esc(f.unit) : ''}</span>
      </label>`;
  }

  function deviceConfigHTML(t) {
    const dev = state.devices[t.deviceId];
    if (!dev) return `<p class="muted">This device is no longer available.</p>${removeFieldHTML()}`;
    const comps = Object.keys(dev.components);
    const comp = t.componentId || 'main';
    const caps = CD.capsOf(dev, comp);
    const prim = caps.includes(t.primary) ? t.primary : CD.defaultPrimary(dev, comp);
    const sec = t.secondary || [];
    const autoIcon = CD.tileModel(Object.assign({}, t, { icon: undefined }), state).icon;
    const auto = tapBehaviour(Object.assign({}, t, { tap: undefined }));
    const autoLabel = auto.kind === 'toggle' ? `Automatic — ${CD.caps[auto.cap].toggleLabel}` : 'Automatic — show details';
    const tapOpts = [['auto', autoLabel]];
    if (!CD.caps[prim].toggle && caps.includes('switch')) tapOpts.push(['toggle', 'Turn the switch on / off']);
    tapOpts.push(['details', 'Show device details'], ['none', 'Do nothing']);
    const others = caps.filter((c) => c !== prim);
    return `
      <section class="field">
        <div class="field-label">Device</div>
        <div class="device-row">
          <span class="dev-ic"><span class="ms">${esc(CD.deviceIcon(dev))}</span></span>
          <div><div class="dev-name">${esc(dev.label)}</div><div class="dev-sub">${esc(dev.room)} · ${esc(dev.model)}</div></div>
          <button class="btn small" type="button" data-cfg="change-device">Change</button>
        </div>
        ${comps.length > 1 ? `<label class="field-label" for="cfg-comp">Component</label>
          <select id="cfg-comp" data-cfg="component">${comps.map((c) => `<option value="${esc(c)}" ${c === comp ? 'selected' : ''}>${esc(CD.compLabel(c))} (${esc(c)})</option>`).join('')}</select>
          <span class="hint">This device has ${comps.length} components — e.g. one per button.</span>` : ''}
      </section>
      <section class="field">
        <label class="field-label" for="cfg-label">Label</label>
        <input type="text" id="cfg-label" data-cfg="label" value="${esc(t.label || '')}" placeholder="${esc(CD.defaultLabel(dev, comp))}" autocomplete="off">
      </section>
      <section class="field">
        <div class="field-label">Main value <span class="hint">Sets the big value, icon, colour and what a tap does.</span></div>
        <div class="opt-list">${caps.map((c) => optRow('radio', 'primary', c, c === prim, dev, comp)).join('')}</div>
      </section>
      <section class="field">
        <div class="field-label">Also show <span class="hint">Up to 3 · visible when the tile is 2 cells wide or larger.</span></div>
        <div class="opt-list">${others.length ? others.map((c) => optRow('checkbox', 'secondary', c, sec.includes(c), dev, comp, !sec.includes(c) && sec.length >= 3)).join('') : '<div class="opt-empty">Nothing else to show for this component.</div>'}</div>
      </section>
      <section class="field">
        <label class="field-label" for="cfg-tap">When tapped</label>
        <select id="cfg-tap" data-cfg="tap">${tapOpts.map(([v, l]) => `<option value="${v}" ${(t.tap || 'auto') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <span class="hint">Long-press or right-click always opens the device details.</span>
      </section>
      ${sizeFieldHTML(t)}
      ${iconFieldHTML(t, autoIcon)}
      ${colorFieldHTML(t, 'Automatic follows the capability category; colour lights use their current colour.')}
      ${removeFieldHTML()}`;
  }

  function linkConfigHTML(t) {
    const others = state.dashboards.filter((d) => d.id !== state.currentId);
    const target = state.dashboards.find((d) => d.id === t.target);
    const autoIcon = (target && target.icon) || 'grid_view';
    const targetField = others.length
      ? `<select id="cfg-target" data-cfg="target">${others.map((d) => `<option value="${esc(d.id)}" ${d.id === t.target ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}${target ? '' : '<option selected disabled>Missing dashboard</option>'}</select>`
      : '<p class="muted">There are no other dashboards yet.</p>';
    return `
      <section class="field">
        <label class="field-label" for="cfg-target">Opens dashboard</label>
        ${targetField}
        <button class="btn small" type="button" data-cfg="new-dash" style="margin-top:8px"><span class="ms">add</span>New dashboard…</button>
      </section>
      <section class="field">
        <label class="field-label" for="cfg-label">Label</label>
        <input type="text" id="cfg-label" data-cfg="label" value="${esc(t.label || '')}" placeholder="${esc(target ? target.name : '')}" autocomplete="off">
      </section>
      <section class="field">
        <label class="check"><input type="checkbox" data-cfg="summary" ${t.summary !== false ? 'checked' : ''}>
          <span><b>Show live summary</b><br><small>Lights on, alerts and warnings from the linked dashboard. Turns red if something there needs attention.</small></span></label>
      </section>
      ${sizeFieldHTML(t)}
      ${iconFieldHTML(t, autoIcon)}
      ${colorFieldHTML(t, '')}
      ${removeFieldHTML()}`;
  }

  function sizeFieldHTML(t) {
    const cols = dash().columns;
    return `<section class="field"><div class="field-label">Size</div>
      <div class="seg">${SIZE_PRESETS.filter(([w]) => w <= cols).map(([w, h]) => `<button type="button" data-cfg="size" data-w="${w}" data-h="${h}" aria-pressed="${t.w === w && t.h === h}">${w}×${h}</button>`).join('')}</div>
      <span class="hint">Or drag the tile's corner on the dashboard.</span></section>`;
  }
  function iconFieldHTML(t, autoIcon) {
    return `<section class="field"><div class="field-label">Icon</div><div class="icon-grid">
      <button type="button" class="auto" data-cfg="icon" data-v="" aria-pressed="${!t.icon}"><span class="ms">${esc(autoIcon)}</span>Auto</button>
      ${TILE_ICONS.map((ic) => `<button type="button" data-cfg="icon" data-v="${ic}" aria-pressed="${t.icon === ic}" title="${ic}" aria-label="${ic}"><span class="ms">${ic}</span></button>`).join('')}
      </div></section>`;
  }
  function colorFieldHTML(t, hint) {
    return `<section class="field"><div class="field-label">Colour</div><div class="swatches">
      <button type="button" class="swatch auto" data-cfg="hue" data-v="" aria-pressed="${t.hue == null}" title="Automatic" aria-label="Automatic colour"></button>
      ${HUES.map((h) => `<button type="button" class="swatch" style="--h:${h}" data-cfg="hue" data-v="${h}" aria-pressed="${t.hue === h}" aria-label="Hue ${h}"></button>`).join('')}
      </div>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</section>`;
  }
  const removeFieldHTML = () => '<section class="field"><button class="btn danger block" type="button" data-cfg="remove"><span class="ms">delete</span>Remove tile</button></section>';

  function onCfgClick(b) {
    const t = findTile(sheetView.tileId);
    if (!t) return;
    switch (b.dataset.cfg) {
      case 'size': {
        const w = +b.dataset.w;
        const h = +b.dataset.h;
        applyRects(resolveLayout(dash().tiles.map(rectOf), t.id, { x: Math.min(t.x, dash().columns - w), y: t.y, w, h }));
        layout();
        break;
      }
      case 'icon':
        if (b.dataset.v) t.icon = b.dataset.v;
        else delete t.icon;
        break;
      case 'hue':
        if (b.dataset.v !== '') t.hue = +b.dataset.v;
        else delete t.hue;
        break;
      case 'remove':
        return removeTile(t.id);
      case 'change-device':
        sheetView = { mode: 'pick', tileId: t.id, q: '' };
        return renderAdd();
      case 'new-dash':
        return newDashboardDialog({ backTo: state.currentId, onCreate: (d) => { t.target = d.id; save(); paint(t); renderConfig(); } });
      default:
        return;
    }
    save();
    paint(t);
    renderConfig();
  }

  function onCfgChange(el) {
    const t = findTile(sheetView.tileId);
    if (!t) return;
    const dev = state.devices[t.deviceId];
    switch (el.dataset.cfg) {
      case 'component':
        t.componentId = el.value;
        t.primary = CD.defaultPrimary(dev, el.value);
        t.secondary = CD.defaultSecondary(dev, el.value, t.primary);
        break;
      case 'primary':
        t.primary = el.value;
        t.secondary = (t.secondary || []).filter((c) => c !== el.value);
        break;
      case 'secondary': {
        const s = (t.secondary || []).filter((c) => c !== el.value);
        if (el.checked) s.push(el.value);
        t.secondary = s.slice(0, 3);
        break;
      }
      case 'tap':
        if (el.value === 'auto') delete t.tap;
        else t.tap = el.value;
        break;
      case 'target':
        t.target = el.value;
        break;
      case 'summary':
        t.summary = el.checked;
        break;
      default:
        return;
    }
    save();
    paint(t);
    renderConfig();
  }

  /* ---------- add tile / pick device ---------- */

  function openAdd(opts) {
    if (!state.editing) enterEdit();
    sheetView = { mode: 'add', tab: opts.tab || 'device', q: '', at: opts.at || null };
    renderAdd();
  }

  function renderAdd() {
    const v = sheetView;
    const picking = v.mode === 'pick';
    const tabs = picking ? '' : `<div class="seg tabs">${[['device', 'Device', 'sensors'], ['link', 'Link to dashboard', 'link']]
      .map(([k, l, ic]) => `<button type="button" data-add="tab" data-v="${k}" aria-pressed="${v.tab === k}"><span class="ms">${ic}</span>${l}</button>`).join('')}</div>`;
    const body = picking || v.tab === 'device'
      ? `<input type="search" data-add="search" placeholder="Search devices, rooms or capabilities" aria-label="Search devices" value="${esc(v.q)}" autocomplete="off"><div class="add-list">${deviceListHTML(v.q)}</div>`
      : linkListHTML();
    showSheet(picking ? 'Change device' : v.at ? `Add tile at column ${v.at.x + 1}, row ${v.at.y + 1}` : 'Add tile', tabs + body, {});
  }

  function deviceListHTML(q) {
    const needle = q.trim().toLowerCase();
    const onDash = new Set(dash().tiles.map((t) => t.deviceId));
    const byRoom = {};
    for (const dev of Object.values(state.devices)) {
      const capLabels = [...new Set(Object.keys(dev.components).flatMap((c) => CD.capsOf(dev, c)))].map((c) => CD.caps[c].label);
      const hay = [dev.label, dev.room, dev.model].concat(capLabels).join(' ').toLowerCase();
      if (needle && !hay.includes(needle)) continue;
      (byRoom[dev.room] = byRoom[dev.room] || []).push({ dev, capLabels });
    }
    const rooms = Object.keys(byRoom).sort((a, b) => a.localeCompare(b));
    if (!rooms.length) return `<p class="muted">No devices match “${esc(q)}”.</p>`;
    const icon = sheetView.mode === 'pick' ? 'chevron_right' : 'add';
    return rooms.map((room) => `<h3 class="room-h">${esc(room)}</h3>` + byRoom[room].map(({ dev, capLabels }) => `
      <button type="button" class="pick" data-add="device" data-id="${esc(dev.deviceId)}">
        <span class="dev-ic"><span class="ms">${esc(CD.deviceIcon(dev))}</span></span>
        <span class="pick-main">${esc(dev.label)}<small>${esc(capLabels.join(' · '))}</small></span>
        ${onDash.has(dev.deviceId) ? '<span class="pill">On dashboard</span>' : ''}
        ${dev.online === false ? '<span class="pill">Offline</span>' : ''}
        <span class="ms add-ic">${icon}</span>
      </button>`).join('')).join('');
  }

  function linkListHTML() {
    const others = state.dashboards.filter((d) => d.id !== state.currentId);
    return `<p class="muted small">A link tile opens another dashboard. It can also show a live summary of that dashboard.</p>` +
      others.map((d) => `
        <button type="button" class="pick" data-add="link" data-id="${esc(d.id)}">
          <span class="dev-ic"><span class="ms">${esc(d.icon)}</span></span>
          <span class="pick-main">${esc(d.name)}<small>${d.tiles.length} tiles · ${d.columns} columns</small></span>
          <span class="ms add-ic">add</span>
        </button>`).join('') + `
      <button type="button" class="pick" data-add="new-dash">
        <span class="dev-ic"><span class="ms">add</span></span>
        <span class="pick-main">New dashboard…<small>Create it, link to it from here and add a link back</small></span>
      </button>`;
  }

  function onAddClick(b) {
    switch (b.dataset.add) {
      case 'tab':
        sheetView.tab = b.dataset.v;
        return renderAdd();
      case 'device':
        if (sheetView.mode === 'pick') return changeDevice(sheetView.tileId, b.dataset.id);
        return addTile(deviceTile(b.dataset.id));
      case 'link':
        return addTile({ type: 'link', target: b.dataset.id, w: 2, h: 1 });
      case 'new-dash':
        return newDashboardDialog({ backTo: state.currentId, onCreate: (d) => addTile({ type: 'link', target: d.id, w: 2, h: 1 }) });
    }
  }

  function deviceTile(devId) {
    const dev = state.devices[devId];
    const primary = CD.defaultPrimary(dev, 'main');
    const secondary = CD.defaultSecondary(dev, 'main', primary);
    return { type: 'device', deviceId: devId, componentId: 'main', primary, secondary, w: secondary.length ? 2 : 1, h: 1 };
  }

  function addTile(t) {
    const d = dash();
    const at = sheetView && sheetView.at;
    t.id = uid(d.id);
    t.w = Math.min(t.w, d.columns);
    const rects = d.tiles.map(rectOf);
    let pos = null;
    if (at) {
      const r = { x: Math.min(at.x, d.columns - t.w), y: at.y, w: t.w, h: t.h };
      if (!rects.some((o) => overlaps(o, r))) pos = r;
    }
    pos = pos || firstFree(rects, t.w, t.h, d.columns);
    t.x = pos.x;
    t.y = pos.y;
    d.tiles.push(t);
    save();
    render();
    openConfig(t.id);
    const el = tileEls.get(t.id);
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function changeDevice(tileId, devId) {
    const t = findTile(tileId);
    const nt = deviceTile(devId);
    Object.assign(t, { deviceId: devId, componentId: 'main', primary: nt.primary, secondary: nt.secondary });
    delete t.label;
    delete t.icon;
    save();
    openConfig(tileId);
  }

  /* ---------- device details ---------- */

  function openDetails(id) {
    const t = findTile(id);
    if (!t) return;
    if (t.type === 'link') return goTo(t.target, true);
    if (!state.devices[t.deviceId]) return;
    sheetView = { mode: 'details', tileId: id, comp: t.componentId || 'main' };
    renderDetails();
  }

  function controlHTML(dev, comp, capId, a) {
    const cap = CD.caps[capId];
    const v = a && a.value;
    const off = dev.online === false ? 'disabled' : '';
    const data = `data-cap="${capId}"`;
    switch (cap.control) {
      case 'toggle':
        return `<button type="button" class="switch${cap.active(v) ? ' on' : ''}" role="switch" aria-checked="${cap.active(v)}" aria-label="${esc(cap.label)}" data-ctl="set" ${data} data-val="${cap.toggle(v)}" ${off}><i></i></button>`;
      case 'lock':
        return `<button type="button" class="btn small" data-ctl="set" ${data} data-val="${cap.toggle(v)}" ${off}><span class="ms">${v === 'locked' ? 'lock_open' : 'lock'}</span>${v === 'locked' ? 'Unlock' : 'Lock'}</button>`;
      case 'shade':
        return `<div class="btn-row"><button type="button" class="btn small" data-ctl="set" ${data} data-val="open" ${off}>Open</button><button type="button" class="btn small" data-ctl="set" ${data} data-val="closed" ${off}>Close</button></div>`;
      case 'level':
        return `<input type="range" min="0" max="100" step="1" value="${v}" data-ctl="range" ${data} aria-label="${esc(cap.label)}" ${off}>`;
      case 'ct':
        return `<input type="range" class="ct" min="2200" max="6500" step="100" value="${v}" data-ctl="range" ${data} aria-label="${esc(cap.label)}" ${off}>`;
      case 'color':
        return `<div class="hues">${[0, 8, 17, 33, 50, 64, 75, 88].map((h) => `<button type="button" class="swatch" style="background:${CD.stColor(h, 80)}" data-ctl="set" ${data} data-val="${h}" aria-pressed="${v === h}" aria-label="${CD.caps.colorControl.format(h).value}" ${off}></button>`).join('')}</div>`;
      case 'setpoint': {
        const f = CD.format(capId, a);
        return `<div class="stepper"><button type="button" data-ctl="step" ${data} data-d="-0.5" aria-label="Lower" ${off}><span class="ms">remove</span></button><output data-v="${v}">${esc(f.value)} ${esc(f.unit)}</output><button type="button" data-ctl="step" ${data} data-d="0.5" aria-label="Raise" ${off}><span class="ms">add</span></button></div>`;
      }
      case 'mode':
        return `<select data-ctl="select" ${data} aria-label="${esc(cap.label)}" ${off}>${cap.options.map((o) => `<option value="${o}" ${o === v ? 'selected' : ''}>${esc(cap.text(o))}</option>`).join('')}</select>`;
      default:
        return '';
    }
  }

  function renderDetails() {
    const t = findTile(sheetView.tileId);
    const dev = t && state.devices[t.deviceId];
    if (!dev) return closeSheet();
    const comp = sheetView.comp;
    const comps = Object.keys(dev.components);
    const caps = CD.capsOf(dev, comp);
    const m = CD.tileModel(t, state);
    const latest = caps.map((c) => { const a = CD.read(dev, comp, c); return a ? a.timestamp : ''; }).sort().pop();
    const status = dev.online === false
      ? `<span class="status off">Offline · last seen ${esc(CD.ago(latest))}</span>`
      : `<span class="status">Online · updated ${esc(CD.ago(latest))}</span>`;
    const rows = caps.map((c) => {
      const cap = CD.caps[c];
      const a = CD.read(dev, comp, c);
      const f = CD.format(c, a);
      const wide = ['level', 'ct', 'color'].includes(cap.control);
      return `<div class="ctl-row${wide ? ' wide' : ''}">
          <span class="ms">${esc(cap.icon(a && a.value, dev))}</span>
          <div class="ctl-main"><div class="ctl-name">${esc(cap.label)}</div><div class="ctl-val">${esc(f.value)}${f.unit ? ' ' + esc(f.unit) : ''}${cap.meta && a ? ' · ' + esc(CD.ago(a.timestamp)) : ''}</div></div>
          <div class="ctl">${controlHTML(dev, comp, c, a)}</div>
        </div>`;
    }).join('');
    const html = `
      <div class="det-head">
        <div class="det-ic" style="--h:${m.hue}"><span class="ms">${esc(CD.deviceIcon(dev))}</span></div>
        <div><div class="det-name">${esc(dev.label)}</div><div class="dev-sub">${esc(dev.room)} · ${esc(dev.model)}</div>${status}</div>
      </div>
      ${comps.length > 1 ? `<div class="seg comp-tabs">${comps.map((c) => `<button type="button" data-ctl="comp" data-v="${esc(c)}" aria-pressed="${c === comp}">${esc(CD.compLabel(c))}</button>`).join('')}</div>` : ''}
      <div class="ctl-list">${rows}</div>
      <button type="button" class="btn block" data-ctl="edit-tile"><span class="ms">tune</span>Edit this tile</button>
      <p class="muted small">Long-press or right-click any tile to open this view.</p>`;
    showSheet('Device', html, { keepScroll: true });
  }

  let stepTimer = null;
  function onCtlClick(b) {
    const k = b.dataset.ctl;
    if (k === 'comp') {
      sheetView.comp = b.dataset.v;
      return renderDetails();
    }
    if (k === 'edit-tile') {
      const id = sheetView.tileId;
      closeSheet();
      enterEdit();
      return openConfig(id);
    }
    const t = findTile(sheetView.tileId);
    const dev = state.devices[t.deviceId];
    const comp = sheetView.comp;
    const capId = b.dataset.cap;
    if (k === 'set') {
      const raw = b.dataset.val;
      return command(dev, comp, capId, isNaN(raw) ? raw : +raw);
    }
    if (k === 'step') {
      // Update the number immediately; send one command once the user stops tapping.
      const out = b.parentElement.querySelector('output');
      const nv = clamp(+out.dataset.v + +b.dataset.d, 10, 30);
      const f = CD.format(capId, { value: nv, unit: 'C' });
      out.dataset.v = nv;
      out.textContent = `${f.value} ${f.unit}`;
      clearTimeout(stepTimer);
      stepTimer = setTimeout(() => command(dev, comp, capId, nv), 600);
    }
  }

  function onCtlChange(el) {
    const t = findTile(sheetView.tileId);
    const dev = state.devices[t.deviceId];
    if (el.dataset.ctl === 'range') command(dev, sheetView.comp, el.dataset.cap, +el.value);
    if (el.dataset.ctl === 'select') command(dev, sheetView.comp, el.dataset.cap, el.value);
  }

  sheet.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('sheet-close')) return closeSheet();
    if (b.dataset.cfg) return onCfgClick(b);
    if (b.dataset.ctl) return onCtlClick(b);
    if (b.dataset.add) return onAddClick(b);
  });
  sheet.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.cfg && el.dataset.cfg !== 'label') onCfgChange(el);
    else if (el.dataset.ctl) onCtlChange(el);
  });
  sheet.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.cfg === 'label') {
      const t = findTile(sheetView.tileId);
      const v = el.value.trim();
      if (v) t.label = v;
      else delete t.label;
      save();
      paint(t);
      updatePreview();
    } else if (el.dataset.add === 'search') {
      sheetView.q = el.value;
      $('.add-list', sheet).innerHTML = deviceListHTML(el.value);
    } else if (el.dataset.ctl === 'range') {
      const f = CD.format(el.dataset.cap, { value: +el.value });
      el.closest('.ctl-row').querySelector('.ctl-val').textContent = `${f.value} ${f.unit}`;
    }
  });
  sheet.addEventListener('pointerdown', (e) => { if (e.target.type === 'range') rangeActive = true; });
  window.addEventListener('pointerup', () => { rangeActive = false; });

  /* ================= dashboard menu & dialogs ================= */

  function toggleMenu(anchor) {
    if (!menu.hidden) return closeMenu();
    menu.innerHTML = state.dashboards.map((d) => `
        <button type="button" class="menu-item${d.id === state.currentId ? ' current' : ''}" role="menuitem" data-go="${esc(d.id)}">
          <span class="ms">${esc(d.icon)}</span><span>${esc(d.name)}</span><span class="menu-meta">${d.tiles.length} tiles</span>
        </button>`).join('') + `
      <hr>
      <button type="button" class="menu-item" role="menuitem" data-mcmd="new"><span class="ms">add</span><span>New dashboard</span></button>
      <button type="button" class="menu-item" role="menuitem" data-mcmd="leak"><span class="ms">water_damage</span><span>Demo: toggle water leak</span></button>
      <button type="button" class="menu-item" role="menuitem" data-mcmd="reset"><span class="ms">restart_alt</span><span>Reset mock-up</span></button>`;
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 266)) + 'px';
    menu.style.top = r.bottom + 6 + 'px';
    menu.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    $('.menu-item', menu).focus();
  }
  function closeMenu() {
    menu.hidden = true;
    const b = $('[data-cmd=menu]', bar);
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  menu.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    const mc = e.target.closest('[data-mcmd]');
    closeMenu();
    if (go) return goTo(go.dataset.go, false);
    if (!mc) return;
    if (mc.dataset.mcmd === 'new') newDashboardDialog({});
    if (mc.dataset.mcmd === 'reset') resetMock();
    if (mc.dataset.mcmd === 'leak') toggleLeak();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('[data-cmd=menu]')) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || dialog.open) return;
    if (!menu.hidden) closeMenu();
    else if (sheet.classList.contains('open')) closeSheet();
  });

  function openDialog(html, onClose) {
    dialog.innerHTML = `<form method="dialog" class="dlg">${html}</form>`;
    dialog.returnValue = '';
    dialog.showModal();
    dialog.addEventListener('close', () => onClose && onClose(dialog.returnValue, $('form', dialog)), { once: true });
  }

  function confirmDialog(heading, text, okLabel, onOk) {
    openDialog(`<h2>${esc(heading)}</h2><p>${esc(text)}</p>
      <div class="dlg-actions"><button class="btn danger-fill" value="ok" autofocus>${esc(okLabel)}</button><button class="btn ghost" value="cancel" formnovalidate>Cancel</button></div>`,
    (v) => v === 'ok' && onOk());
  }

  function dashFormHTML(d, isNew) {
    const canDelete = !isNew && state.dashboards.length > 1;
    return `<h2>${isNew ? 'New dashboard' : 'Dashboard settings'}</h2>
      <label class="field-label" for="df-name">Name</label>
      <input type="text" id="df-name" name="name" required maxlength="40" value="${esc(d.name)}" placeholder="e.g. Upstairs" autocomplete="off">
      <div class="field-label mt">Icon</div>
      <div class="icon-grid">${DASH_ICONS.map((ic) => `<label class="icon-opt"><input type="radio" name="icon" value="${ic}" ${ic === d.icon ? 'checked' : ''} aria-label="${ic}"><span><span class="ms">${ic}</span></span></label>`).join('')}</div>
      <label class="field-label mt" for="df-cols">Columns <output id="df-cols-out">${d.columns}</output></label>
      <input type="range" id="df-cols" name="columns" min="3" max="12" value="${d.columns}">
      <p class="hint">Phones and narrow windows flow tiles into fewer columns automatically.</p>
      <label class="check" style="margin-top:14px"><input type="checkbox" name="fit" ${d.fit ? 'checked' : ''}>
        <span><b>Fit to screen height</b><br><small>Stretches rows so the whole dashboard fits without scrolling — good for wall-mounted tablets.</small></span></label>
      <div class="dlg-actions">
        <button class="btn primary" value="ok">${isNew ? 'Create' : 'Save'}</button>
        <button class="btn ghost" value="cancel" formnovalidate>Cancel</button>
        ${canDelete ? '<button class="btn danger left" value="delete" formnovalidate><span class="ms">delete</span>Delete</button>' : ''}
      </div>`;
  }
  function bindColumnsOutput() {
    const r = $('#df-cols', dialog);
    r.addEventListener('input', () => { $('#df-cols-out', dialog).value = r.value; });
  }
  function readDashForm(d, form) {
    const fd = new FormData(form);
    d.name = String(fd.get('name') || '').trim() || d.name || 'Dashboard';
    d.icon = fd.get('icon') || 'grid_view';
    d.columns = +fd.get('columns');
    d.fit = fd.get('fit') === 'on';
  }

  function dashboardSettings() {
    const d = dash();
    openDialog(dashFormHTML(d, false), (v, form) => {
      if (v === 'delete') {
        return confirmDialog(`Delete “${d.name}”?`, 'Its tiles are removed. Link tiles that point to it will show as missing.', 'Delete', () => deleteDashboard(d.id));
      }
      if (v !== 'ok') return;
      readDashForm(d, form);
      fitTilesToColumns(d);
      save();
      render();
    });
    bindColumnsOutput();
  }

  function newDashboardDialog(opts) {
    openDialog(dashFormHTML({ name: '', icon: 'grid_view', columns: 6, fit: false }, true), (v, form) => {
      if (v !== 'ok') return;
      const d = { id: '', name: '', icon: 'grid_view', columns: 6, fit: false, tiles: [] };
      readDashForm(d, form);
      let id = d.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dashboard';
      while (state.dashboards.some((x) => x.id === id)) id += '-2';
      d.id = id;
      if (opts.backTo) {
        const back = state.dashboards.find((x) => x.id === opts.backTo);
        d.tiles.push({ id: uid(id), type: 'link', target: opts.backTo, x: 0, y: 0, w: 1, h: 1, label: back ? back.name : undefined, summary: false });
      }
      state.dashboards.push(d);
      save();
      toast(`Created “${d.name}”`);
      if (opts.onCreate) return opts.onCreate(d);
      state.editAfterRoute = true;
      goTo(d.id, false);
    });
    bindColumnsOutput();
  }

  function deleteDashboard(id) {
    if (state.editing && dash().id === id) {
      state.editing = false;
      state.snapshot = null;
    }
    state.dashboards = state.dashboards.filter((d) => d.id !== id);
    state.navStack = state.navStack.filter((x) => x !== id);
    save();
    toast('Dashboard deleted');
    if (location.hash === '#/' + state.dashboards[0].id) route();
    else location.hash = '#/' + state.dashboards[0].id;
  }

  function resetMock() {
    confirmDialog('Reset the mock-up?', 'This restores the sample dashboards and device states and discards your changes.', 'Reset', () => {
      try { localStorage.removeItem(STORE_KEY); } catch (e) { /* storage unavailable */ }
      state.dashboards = clone(CD.mockDashboards);
      state.devices = clone(CD.mockDevices);
      state.editing = false;
      state.snapshot = null;
      state.navStack = [];
      if (location.hash === '#/home') route();
      else location.hash = '#/home';
    });
  }

  function toggleLeak() {
    const dev = state.devices['water-leak'];
    const wet = CD.read(dev, 'main', 'waterSensor').value === 'wet';
    applyState(dev, 'main', 'waterSensor', wet ? 'dry' : 'wet');
    refresh(dev.deviceId);
    toast(wet ? 'Leak sensor is dry again' : 'Leak sensor reports water — see the Kitchen link tile and leak tile');
  }

  /* ================= toast ================= */

  let toastTimer = null;
  function toast(msg, actionLabel, action) {
    toastEl.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button type="button" class="toast-btn">${esc(actionLabel)}</button>` : ''}`;
    toastEl.classList.add('show');
    if (action) {
      $('button', toastEl).addEventListener('click', () => {
        toastEl.classList.remove('show');
        action();
      });
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), action ? 6000 : 3000);
  }

  /* ================= live updates (simulated device events) ================= */

  setInterval(() => {
    if (drag && drag.started) return;
    const changed = [];
    for (const dev of Object.values(state.devices)) {
      if (dev.online === false) continue;
      const c = dev.components.main;
      let hit = false;
      if (c.powerMeter && c.powerMeter.power.value > 0 && Math.random() < 0.35) {
        const p = c.powerMeter.power.value * (1 + (Math.random() - 0.5) * 0.06);
        setAttr(c, 'powerMeter', 'power', p >= 100 ? Math.round(p) : Math.round(p * 10) / 10);
        hit = true;
      }
      if (c.temperatureMeasurement && Math.random() < 0.1) {
        setAttr(c, 'temperatureMeasurement', 'temperature', Math.round((c.temperatureMeasurement.temperature.value + (Math.random() < 0.5 ? -0.1 : 0.1)) * 10) / 10);
        hit = true;
      }
      if (c.motionSensor && Math.random() < 0.12) {
        setAttr(c, 'motionSensor', 'motion', c.motionSensor.motion.value === 'active' ? 'inactive' : 'active');
        hit = true;
      }
      if (hit) changed.push(dev.deviceId);
    }
    changed.forEach(refresh);
  }, 4000);

  // Keep the clock and "x minutes ago" texts fresh.
  setInterval(() => {
    tickClock();
    if (!drag) dash().tiles.forEach(paint);
  }, 30000);

  /* ================= boot ================= */

  emptyEl.addEventListener('click', (e) => {
    if (e.target.closest('button')) openAdd({});
  });
  let lastWidth = 0;
  new ResizeObserver(() => {
    if (grid.clientWidth !== lastWidth) {
      lastWidth = grid.clientWidth;
      layout();
    }
  }).observe(grid);
  window.addEventListener('resize', () => { if (dash().fit) layout(); });
  // Fonts change the header height, which matters for fit-to-screen dashboards.
  if (document.fonts) document.fonts.ready.then(() => layout());

  route();
})();
