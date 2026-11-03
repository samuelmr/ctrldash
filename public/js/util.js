/*
 * Ctrl- client utilities. ES5 only: the oldest supported browser is Safari 9 (iPad 2,
 * iOS 9.3.5), so no arrow functions, let/const, template literals, fetch or Intl.
 */
var CD = window.CD = window.CD || {};
(function () {
  'use strict';
  var U = CD.u = {};
  CD.version = document.documentElement.getAttribute('data-v') || '';

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  U.esc = function (s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; });
  };

  U.extend = function (target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
    }
    return target;
  };
  U.clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  U.values = function (o) { var out = []; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out.push(o[k]); return out; };
  U.each = function (list, fn) { for (var i = 0; i < list.length; i++) fn(list[i], i); };
  U.find = function (list, fn) { for (var i = 0; i < list.length; i++) if (fn(list[i], i)) return list[i]; return null; };
  U.has = function (list, x) { return list.indexOf(x) >= 0; };
  U.unique = function (list) { var out = []; U.each(list, function (x) { if (out.indexOf(x) < 0) out.push(x); }); return out; };
  U.clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
  U.uid = function (prefix) { return (prefix || 'id') + '-' + Math.random().toString(36).slice(2, 9); };
  U.title = function (s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); };
  U.pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
  U.slug = function (s) {
    return String(s || '').toLowerCase()
      .replace(/[åä]/g, 'a').replace(/ö/g, 'o').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'dashboard';
  };

  U.$ = function (sel, root) { return (root || document).querySelector(sel); };
  U.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  U.closest = function (el, sel) {
    while (el && el.nodeType === 1) {
      if ((el.matches || el.webkitMatchesSelector).call(el, sel)) return el;
      el = el.parentNode;
    }
    return null;
  };
  // Delegated event listener: fn(event, matchedElement)
  U.on = function (root, type, sel, fn) {
    root.addEventListener(type, function (e) {
      var el = U.closest(e.target, sel);
      if (el && root.contains(el)) fn(e, el);
    }, false);
  };

  // ---- storage (Safari private mode throws on setItem) ----
  U.store = {
    get: function (key, fallback) {
      try { var v = window.localStorage.getItem('ctrldash.' + key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem('ctrldash.' + key, JSON.stringify(value)); } catch (e) { /* unavailable */ }
    }
  };

  // ---- HTTP (XMLHttpRequest wrapped in a Promise) ----
  U.api = function (method, url, body, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.setRequestHeader('Accept', 'application/json');
      if (method !== 'GET') xhr.setRequestHeader('X-CtrlDash', '1');
      if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json');
      if (opts.timeout) xhr.timeout = opts.timeout;
      if (opts.onXhr) opts.onXhr(xhr);
      xhr.onload = function () {
        var data = null;
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { data = null; }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
        var err = new Error((data && data.error) || ('Request failed (' + xhr.status + ')'));
        err.status = xhr.status;
        err.code = data && data.code;
        reject(err);
      };
      xhr.onerror = function () { var e = new Error('Network error'); e.status = 0; reject(e); };
      xhr.ontimeout = function () { var e = new Error('Timed out'); e.status = 0; e.timeout = true; reject(e); };
      xhr.onabort = function () { var e = new Error('Aborted'); e.status = 0; e.aborted = true; reject(e); };
      xhr.send(body !== undefined ? JSON.stringify(body) : null);
    });
  };
  U.query = function (params) {
    var parts = [];
    for (var k in params) if (params[k] !== undefined && params[k] !== null) parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    return parts.join('&');
  };

  // ---- formatting (no Intl on iOS 9) ----
  U.settings = { decimalComma: /^(fi|sv|de|fr|nl|da|nb|no|et|es|it|pt|ru|pl)/i.test(navigator.language || 'fi') };
  U.num = function (v, digits) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    var s = v.toFixed(digits || 0);
    if (s === '-0' || /^-0[.,]0+$/.test(s)) s = s.slice(1);
    var parts = s.split('.');
    // Thin space as thousands separator for 5+ digit numbers (21 691), like fi-FI.
    var intPart = parts[0];
    var neg = intPart.charAt(0) === '-';
    if (neg) intPart = intPart.slice(1);
    if (intPart.length > 4) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (neg ? '−' : '') + intPart + (parts[1] ? (U.settings.decimalComma ? ',' : '.') + parts[1] : '');
  };

  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  U.DAYS = DAYS;
  U.time = function (d) { d = new Date(d); return U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes()); };
  U.dayName = function (d) { return DAYS[new Date(d).getDay()]; };
  U.dateShort = function (d) { d = new Date(d); return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()]; };
  U.sameDay = function (a, b) {
    a = new Date(a); b = new Date(b);
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  };
  // "Today", "Tomorrow" or "Fri 31 Oct"
  U.relDay = function (d) {
    var now = new Date();
    var tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (U.sameDay(d, now)) return 'Today';
    if (U.sameDay(d, tomorrow)) return 'Tomorrow';
    return U.dateShort(d);
  };
  // Parses "2026-10-31T14:00" (local, from Open-Meteo) or ISO strings.
  U.parseLocal = function (s) {
    var m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?/.exec(s || '');
    if (!m) return new Date(s);
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  };
  U.ago = function (ts) {
    if (!ts) return '';
    var s = (Date.now() - new Date(ts).getTime()) / 1000;
    if (isNaN(s)) return '';
    if (s < 45) return 'just now';
    if (s < 3600) { var m = Math.round(s / 60); return m + ' min ago'; }
    if (s < 86400) { var h = Math.round(s / 3600); return h + (h === 1 ? ' hour ago' : ' hours ago'); }
    var d = Math.round(s / 86400);
    return d === 1 ? 'yesterday' : d + ' days ago';
  };

  // ---- icons (SVG sprite) ----
  CD.iconNames = {};
  U.icon = function (name, cls, filled) {
    var id = name;
    if (filled && CD.iconNames[name + '-fill']) id = name + '-fill';
    if (!CD.iconNames[id] && CD.iconsLoaded) id = 'help';
    return '<svg class="ic' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use xlink:href="#i-' + id + '"></use></svg>';
  };
  U.loadIcons = function (url) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onload = function () {
        var holder = document.createElement('div');
        holder.style.display = 'none';
        holder.innerHTML = xhr.responseText;
        document.body.insertBefore(holder, document.body.firstChild);
        U.each(holder.querySelectorAll('symbol'), function (s) { CD.iconNames[s.id.slice(2)] = true; });
        CD.iconsLoaded = true;
        resolve();
      };
      xhr.onerror = function () { resolve(); };
      xhr.send(null);
    });
  };

  // Modern browsers make document-level touch listeners passive (preventDefault ignored).
  // Old Safari doesn't understand the options object, so detect support first.
  var passiveSupported = false;
  try {
    window.addEventListener('test', null, Object.defineProperty({}, 'passive', { get: function () { passiveSupported = true; return false; } }));
  } catch (e) { /* old browser */ }
  U.activeListener = passiveSupported ? { passive: false } : false;

  U.debounce = function (fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  };
})();
