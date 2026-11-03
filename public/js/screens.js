/* Full-page screens: sign-in, welcome, settings, dashboard list, share import. */
(function () {
  'use strict';
  var U = CD.u;
  var S = CD.state;
  var app = CD.app;
  var X = CD.screens = CD.screens || {};

  function page(html, narrow) {
    CD.app.renderBarSimple();
    app.showScreen('<div class="screen' + (narrow ? ' narrow' : '') + '">' + html + '</div>');
    // Bind listeners to the fresh inner element so they don't pile up on #screen.
    return app.el.screen.firstChild;
  }

  // Header for non-dashboard screens.
  app.renderBarSimple = function (title) {
    var bar = app.el.bar;
    bar.className = 'bar';
    var signedIn = S.me && S.me.user;
    bar.innerHTML = (signedIn && S.dashboards.length ? '<a class="icon-btn" href="#/" aria-label="Back to dashboards">' + U.icon('arrow_back') + '</a>' : '') +
      '<div class="bar-title"><span class="logo">Ctrl<b>-</b></span>' + (title ? '<span class="name">' + U.esc(title) + '</span>' : '') + '</div><div class="spacer"></div>' +
      (signedIn ? '<a class="icon-btn" href="#/settings" aria-label="Settings">' + U.icon('settings') + '</a>' : '');
  };

  function reload() {
    return app.loadMe().then(function () { app.route(); });
  }

  // ================================================================ sign in
  X.login = function () {
    document.title = 'Sign in · Ctrl-';
    var signup = false;
    var root = page('<div class="card login">' +
      '<h1 class="logo big">Ctrl<b>-</b></h1><p class="muted">Control dashboards for your SmartThings home.</p>' +
      '<form id="login-form" novalidate>' +
      '<label class="field-label" for="li-user">Username</label><input type="text" id="li-user" name="username" autocomplete="username" autocapitalize="off" autocorrect="off">' +
      '<label class="field-label mt" for="li-pass">Password</label><input type="password" id="li-pass" name="password" autocomplete="current-password">' +
      '<p class="error" id="li-error"></p>' +
      '<button class="btn primary block" type="submit" id="li-submit">Sign in</button>' +
      (S.me && S.me.allowSignup !== false ? '<p class="center small"><a href="#" id="li-toggle">New here? Create an account</a></p>' : '') +
      '</form></div>', true);
    var form = U.$('#login-form', root);
    var toggle = U.$('#li-toggle', root);
    if (toggle) toggle.addEventListener('click', function (e) {
      e.preventDefault();
      signup = !signup;
      U.$('#li-submit', root).textContent = signup ? 'Create account' : 'Sign in';
      toggle.textContent = signup ? 'Already have an account? Sign in' : 'New here? Create an account';
      form.elements.password.setAttribute('autocomplete', signup ? 'new-password' : 'current-password');
    }, false);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = { username: form.elements.username.value.trim(), password: form.elements.password.value };
      U.api('POST', signup ? '/api/signup' : '/api/login', body).then(reload, function (err) {
        U.$('#li-error', root).textContent = err.message;
      });
    }, false);
  };

  // ================================================================ welcome (no dashboards yet)
  X.welcome = function () {
    document.title = 'Welcome · Ctrl-';
    var locs = app.locationsOfMe();
    var html = '<h1>Welcome, ' + U.esc(S.me.user.username) + '</h1>';
    if (!locs.length) {
      html += '<div class="card"><h2>1. Connect your home</h2><p>Ctrl- reads and controls your devices through SmartThings. You choose one location per connection; connect each home separately.</p>' +
        connectButtons() + '</div>';
    } else {
      html += '<div class="card"><h2>Create your first dashboards</h2><p>Ctrl- can draft dashboards from your rooms and devices: an overview with scenes, presence, safety and energy, one dashboard per room, lights, heating and a compact one for phones. You can change everything afterwards.</p>' +
        locs.map(function (l) {
          return '<button class="btn primary mt" type="button" data-starter="' + U.esc(l.locationId) + '">' + U.icon('dashboard_customize') + 'Create starter dashboards for ' + U.esc(l.name) + '</button> ';
        }).join('') +
        '<p class="mt"><button class="btn" type="button" data-blank>' + U.icon('add') + 'Start from an empty dashboard</button></p>' +
        '<p class="small muted mt">Connected: ' + locs.map(function (l) { return U.esc(l.name); }).join(', ') + ' · <a href="#/settings">connect more</a></p></div>';
    }
    var root = page(html, true);
    bindStarter(root);
    U.on(root, 'click', '[data-blank]', function () { CD.edit.newDashboard({}); });
  };

  function connectButtons() {
    var html = '';
    if (S.me.smartthingsConfigured) html += '<a class="btn primary" href="/auth/smartthings/start">' + U.icon('link') + 'Connect a SmartThings location</a> ';
    else html += '<p class="error">SmartThings sign-in is not configured on this server yet.</p>';
    U.each(S.me.fixtures || [], function (f) {
      html += '<button class="btn" type="button" data-fixture="' + U.esc(f.fixture) + '">' + U.icon('science') + 'Try with “' + U.esc(f.name) + '”</button> ';
    });
    return '<div class="btn-row wrap">' + html + '</div>';
  }

  function bindFixtures(root) {
    U.on(root, 'click', '[data-fixture]', function (e, b) {
      U.api('POST', '/api/connections/fixture', { fixture: b.getAttribute('data-fixture') }).then(reload, function (err) { app.toast(err.message); });
    });
  }

  function bindStarter(root) {
    bindFixtures(root);
    U.on(root, 'click', '[data-starter]', function (e, b) {
      b.disabled = true;
      X.createStarter(b.getAttribute('data-starter')).then(function (ids) {
        app.toast('Created ' + ids.length + ' dashboards');
        location.hash = '#/d/' + encodeURIComponent(ids[0]);
      }, function (err) { b.disabled = false; app.toast(err.message); });
    });
  }

  // ================================================================ settings
  X.settings = function (hash) {
    document.title = 'Settings · Ctrl-';
    var params = {};
    (hash.split('?')[1] || '').split('&').forEach(function (kv) {
      if (!kv) return;
      var p = kv.split('=');
      params[decodeURIComponent(p[0])] = decodeURIComponent((p[1] || '').replace(/\+/g, ' '));
    });
    var me = S.me;
    var locs = app.locationsOfMe();
    var html = '<h1>Settings</h1>';
    if (params.error) html += '<p class="banner error">' + U.esc(params.error) + '</p>';
    if (params.connected) html += '<p class="banner ok">Connected: ' + U.esc(params.connected) + '</p>';

    // Locations
    html += '<section class="card"><h2>SmartThings locations</h2>';
    if (!locs.length) html += '<p class="muted">None connected yet.</p>';
    U.each(me.connections, function (c) {
      U.each(c.locations, function (l) {
        html += '<div class="list-row">' + U.icon(c.provider === 'fixture' ? 'science' : 'home') + '<div class="grow"><b>' + U.esc(l.name) + '</b><div class="muted small">' +
          (c.provider === 'fixture' ? 'Demo data (commands are simulated)' : c.status === 'expired' ? '<span class="error">Authorization expired – connect again</span>' : 'Connected through SmartThings') + '</div></div>' +
          '<button class="btn small" type="button" data-starter="' + U.esc(l.locationId) + '">' + U.icon('dashboard_customize') + '<span class="lbl">Starter dashboards</span></button> ' +
          '<button class="btn small danger" type="button" data-disconnect="' + U.esc(c.id) + '">Disconnect</button></div>';
      });
    });
    html += '<div class="mt">' + connectButtons() + '</div>' +
      '<p class="hint">Connect your locations one at a time: the SmartThings consent page lets you pick one location per connection.</p></section>';

    // Integrations
    html += '<section class="card"><h2>Calendars, mail and music</h2><p class="muted small">Secrets stay on the server (encrypted) and are not included when you share a dashboard.</p>';
    U.each(me.integrations, function (i) {
      html += '<div class="list-row">' + U.icon(i.type === 'calendar' ? 'calendar_month' : i.type === 'mail' ? 'mail' : 'music_note') +
        '<div class="grow"><b>' + U.esc(i.name) + '</b><div class="muted small">' + U.esc(i.type === 'calendar' ? 'Calendar · ' + (i.public.host || '') : i.type === 'mail' ? 'Mail · ' + i.public.user + ' @ ' + i.public.host : 'Spotify') + '</div></div>' +
        '<button class="btn small danger" type="button" data-remove-integration="' + U.esc(i.id) + '">Remove</button></div>';
    });
    html += '<div class="btn-row wrap mt"><button class="btn" type="button" data-add-integration="calendar">' + U.icon('calendar_month') + 'Add calendar</button> ' +
      '<button class="btn" type="button" data-add-integration="mail">' + U.icon('mail') + 'Add mail account</button> ' +
      (me.spotifyConfigured ? '<a class="btn" href="/auth/spotify/start">' + U.icon('music_note') + 'Connect Spotify</a>' : '<span class="muted small">Spotify control is not configured on this server.</span>') + '</div></section>';

    // This device
    var dashOpts = '<option value="">First dashboard</option>' + S.dashboards.map(function (d) {
      return '<option value="' + U.esc(d.id) + '"' + (S.device.startDashboard === d.id ? ' selected' : '') + '>' + U.esc(d.name) + '</option>';
    }).join('');
    html += '<section class="card"><h2>This device</h2><p class="muted small">Stored only in this browser – set each wall iPad separately.</p>' +
      '<label class="field-label" for="st-start">Start dashboard</label><select id="st-start" data-dev="startDashboard">' + dashOpts + '</select>' +
      '<label class="field-label mt" for="st-theme">Theme</label><select id="st-theme" data-dev="theme">' +
      [['', 'Dashboard default'], ['auto', 'Follow the device'], ['light', 'Light'], ['dark', 'Dark']].map(function (o) {
        return '<option value="' + o[0] + '"' + ((S.device.theme || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select>' +
      '<label class="check mt"><input type="checkbox" data-dev="kiosk"' + (S.device.kiosk ? ' checked' : '') + '><span><b>Kiosk mode</b><br><small>Hides editing and settings on this device. To leave kiosk mode, hold the top-right corner of the screen for 2 seconds.</small></span></label>' +
      '<p class="hint">Tip for wall iPads: add Ctrl- to the home screen, then use Guided Access (Settings → Accessibility) and turn off Auto-Lock.</p></section>';

    // Account
    html += '<section class="card"><h2>Account</h2><p>Signed in as <b>' + U.esc(me.user.username) + '</b></p>' +
      '<label class="check"><input type="checkbox" id="st-comma"' + (U.settings.decimalComma ? ' checked' : '') + '><span>Decimal comma (21,5 °C)</span></label>' +
      '<div class="btn-row wrap mt"><button class="btn" type="button" id="st-password">Change password</button> <button class="btn" type="button" id="st-logout">' + U.icon('logout') + 'Sign out</button></div></section>' +
      '<p class="muted small center">Ctrl- ' + U.esc(CD.version) + ' · <a href="/mockups/">UI mock-ups</a></p>';

    var root = page(html);
    bindStarter(root);
    U.on(root, 'click', '[data-disconnect]', function (e, b) {
      CD.modal.confirm('Disconnect this location?', 'Tiles that use its devices stop updating until you connect it again.', 'Disconnect', function () {
        U.api('DELETE', '/api/connections/' + encodeURIComponent(b.getAttribute('data-disconnect'))).then(reload, function (err) { app.toast(err.message); });
      });
    });
    U.on(root, 'click', '[data-add-integration]', function (e, b) { X.integrationForm(b.getAttribute('data-add-integration'), function () { reload(); }); });
    U.on(root, 'click', '[data-remove-integration]', function (e, b) {
      CD.modal.confirm('Remove this integration?', 'Tiles that use it will ask you to choose another one.', 'Remove', function () {
        U.api('DELETE', '/api/integrations/' + encodeURIComponent(b.getAttribute('data-remove-integration'))).then(reload, function (err) { app.toast(err.message); });
      });
    });
    root.addEventListener('change', function (e) {
      var k = e.target.getAttribute('data-dev');
      if (k) {
        var v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        if (v === '' || v === false) delete S.device[k]; else S.device[k] = v;
        app.saveDevice();
        app.applyTheme();
        app.toast('Saved on this device');
      }
      if (e.target.id === 'st-comma') {
        U.settings.decimalComma = e.target.checked;
        U.api('PUT', '/api/settings', { decimalComma: e.target.checked });
      }
    }, false);
    U.$('#st-logout', root).addEventListener('click', function () {
      U.api('POST', '/api/logout', {}).then(function () { S.me = { user: null }; location.hash = '#/'; app.route(); });
    }, false);
    U.$('#st-password', root).addEventListener('click', function () {
      CD.modal.open({
        title: 'Change password',
        body: '<label class="field-label" for="pw-cur">Current password</label><input type="password" id="pw-cur" name="current" autocomplete="current-password">' +
          '<label class="field-label mt" for="pw-new">New password</label><input type="password" id="pw-new" name="password" autocomplete="new-password">' +
          '<p class="hint">Other devices are signed out.</p>',
        buttons: [{ label: 'Change', value: 'ok', cls: 'primary', submit: true }, { label: 'Cancel', value: 'cancel', cls: 'ghost' }],
        onClose: function (v, form) {
          if (v !== 'ok') return;
          U.api('POST', '/api/password', { current: form.elements.current.value, password: form.elements.password.value })
            .then(function () { app.toast('Password changed'); }, function (err) { app.toast(err.message); });
        }
      });
    }, false);
  };

  // ================================================================ integrations
  X.integrationForm = function (type, done) {
    var body;
    if (type === 'calendar') {
      body = '<p class="muted small">Use the calendar\'s <b>secret iCal address</b>. Google Calendar: Settings → (your calendar) → Integrate calendar → “Secret address in iCal format”. iCloud: share the calendar publicly and copy the webcal:// link.</p>' +
        '<label class="field-label" for="in-name">Name</label><input type="text" id="in-name" name="name" placeholder="e.g. Family">' +
        '<label class="field-label mt" for="in-url">iCal address</label><input type="url" id="in-url" name="url" placeholder="https://…/basic.ics" autocapitalize="off">';
    } else {
      body = '<p class="muted small">Counts unread messages over IMAP. For Gmail, turn on 2-step verification and create an <b>app password</b>; host <code>imap.gmail.com</code>.</p>' +
        '<label class="field-label" for="in-name">Name</label><input type="text" id="in-name" name="name" placeholder="e.g. Work mail">' +
        '<label class="field-label mt" for="in-host">IMAP server</label><input type="text" id="in-host" name="host" placeholder="imap.gmail.com" autocapitalize="off">' +
        '<label class="field-label mt" for="in-user">Username</label><input type="text" id="in-user" name="user" autocapitalize="off" autocomplete="off">' +
        '<label class="field-label mt" for="in-pass">Password or app password</label><input type="password" id="in-pass" name="password" autocomplete="new-password">' +
        '<label class="field-label mt" for="in-box">Folder</label><input type="text" id="in-box" name="mailbox" value="INBOX" autocapitalize="off">';
    }
    CD.modal.open({
      title: type === 'calendar' ? 'Add a calendar' : 'Add a mail account', body: body,
      buttons: [{ label: 'Add', value: 'ok', cls: 'primary', submit: true }, { label: 'Cancel', value: 'cancel', cls: 'ghost' }],
      onClose: function (v, form) {
        if (v !== 'ok') return;
        var f = form.elements;
        var payload = type === 'calendar'
          ? { type: 'calendar', name: f.name.value, secret: { url: f.url.value } }
          : { type: 'mail', name: f.name.value, secret: { host: f.host.value, user: f.user.value, password: f.password.value, mailbox: f.mailbox.value, port: 993 } };
        U.api('POST', '/api/integrations', payload).then(function (integration) {
          S.me.integrations.push(integration);
          app.toast('Added ' + integration.name);
          if (done) done(integration);
        }, function (err) { app.toast(err.message); });
      }
    });
  };

  // ================================================================ dashboard list
  // Names of the locations a dashboard's tiles use; ones no longer connected are flagged.
  function dashboardLocations(d) {
    var names = {};
    U.each(app.locationsOfMe(), function (l) { names[l.locationId] = l.name; });
    var seen = {}, out = [], missing = 0;
    U.each(d.tiles, function (t) {
      if (!t.locationId || seen[t.locationId] || (t.type === 'weather' && typeof t.lat === 'number')) return;
      seen[t.locationId] = true;
      if (names[t.locationId]) out.push(U.esc(names[t.locationId])); else missing++;
    });
    if (missing) out.push('<span class="error">' + (missing === 1 ? 'a location' : missing + ' locations') + ' not connected</span>');
    return out.length ? ' · ' + out.join(', ') : '';
  }

  X.dashboards = function () {
    document.title = 'Dashboards · Ctrl-';
    var html = '<h1>Dashboards</h1><div class="card">';
    U.each(S.dashboards, function (d, i) {
      html += '<div class="list-row">' + U.icon(d.icon) + '<div class="grow"><a href="#/d/' + encodeURIComponent(d.id) + '"><b>' + U.esc(d.name) + '</b></a>' +
        '<div class="muted small">' + d.tiles.length + ' tiles · ' + d.columns + ' columns' + dashboardLocations(d) + (d.copiedFrom ? ' · copied from ' + U.esc(d.copiedFrom) : '') + '</div></div>' +
        '<button class="icon-btn" type="button" data-move="' + i + '" data-dir="-1" aria-label="Move up"' + (i === 0 ? ' disabled' : '') + '>' + U.icon('arrow_upward') + '</button>' +
        '<button class="icon-btn" type="button" data-move="' + i + '" data-dir="1" aria-label="Move down"' + (i === S.dashboards.length - 1 ? ' disabled' : '') + '>' + U.icon('arrow_downward') + '</button>' +
        '<button class="icon-btn" type="button" data-share="' + U.esc(d.id) + '" aria-label="Share">' + U.icon('share') + '</button>' +
        '<button class="icon-btn" type="button" data-delete="' + U.esc(d.id) + '" aria-label="Delete">' + U.icon('delete') + '</button></div>';
    });
    html += '</div><div class="btn-row wrap"><button class="btn primary" type="button" data-new>' + U.icon('add') + 'New dashboard</button> ' +
      '<button class="btn" type="button" data-import>' + U.icon('download') + 'Add a shared dashboard</button></div>';
    var root = page(html, true);
    U.on(root, 'click', '[data-new]', function () { CD.edit.newDashboard({}); });
    U.on(root, 'click', '[data-move]', function (e, b) {
      var i = +b.getAttribute('data-move');
      var j = i + +b.getAttribute('data-dir');
      var tmp = S.dashboards[i];
      S.dashboards[i] = S.dashboards[j];
      S.dashboards[j] = tmp;
      U.api('POST', '/api/dashboards/order', { ids: S.dashboards.map(function (d) { return d.id; }) });
      X.dashboards();
    });
    U.on(root, 'click', '[data-delete]', function (e, b) {
      var d = U.find(S.dashboards, function (x) { return x.id === b.getAttribute('data-delete'); });
      CD.modal.confirm('Delete “' + d.name + '”?', 'This cannot be undone. Link tiles that point to it will show as missing.', 'Delete', function () {
        U.api('DELETE', '/api/dashboards/' + encodeURIComponent(d.id)).then(function () {
          S.dashboards.splice(S.dashboards.indexOf(d), 1);
          X.dashboards();
        }, function (err) { app.toast(err.message); });
      });
    });
    U.on(root, 'click', '[data-share]', function (e, b) { X.shareDialog(b.getAttribute('data-share')); });
    U.on(root, 'click', '[data-import]', function () {
      CD.modal.open({
        title: 'Add a shared dashboard', body: '<label class="field-label" for="imp">Share link</label><input type="url" id="imp" name="link" placeholder="https://…/#/share/…" autocapitalize="off">',
        buttons: [{ label: 'Open', value: 'ok', cls: 'primary', submit: true }, { label: 'Cancel', value: 'cancel', cls: 'ghost' }],
        onClose: function (v, form) {
          var m = v === 'ok' && /share\/([\w-]+)/.exec(form.elements.link.value);
          if (m) location.hash = '#/share/' + m[1];
        }
      });
    });
  };

  X.shareDialog = function (id) {
    var d = U.find(S.dashboards, function (x) { return x.id === id; });
    U.api('POST', '/api/dashboards/' + encodeURIComponent(id) + '/share', {}).then(function (res) {
      var url = location.protocol + '//' + location.host + '/#/share/' + res.token;
      CD.modal.open({
        title: 'Share “' + d.name + '”',
        body: '<p class="muted">Anyone with a Ctrl- account who opens this link can add a <b>copy</b> of this dashboard (and the dashboards it links to). Later changes are not synced. Calendars, mail accounts and Spotify are not shared, and device tiles work only if they have the same SmartThings location connected.</p>' +
          '<input type="text" id="share-url" readonly value="' + U.esc(url) + '">',
        buttons: [{ label: 'Copy link', value: 'copy', cls: 'primary' }, { label: 'Close', value: 'close', cls: 'ghost' }, { label: 'Stop sharing', value: 'stop', cls: 'danger' }],
        onOpen: function (form) { var i = U.$('#share-url', form); i.addEventListener('focus', function () { i.select(); }, false); },
        onClose: function (v, form) {
          if (v === 'copy') {
            var input = U.$('#share-url', form);
            input.focus();
            input.setSelectionRange(0, 9999);
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
            app.toast(ok ? 'Link copied' : 'Copy the link manually');
            if (!ok) X.shareDialog(id);
          }
          if (v === 'stop') U.api('DELETE', '/api/dashboards/' + encodeURIComponent(id) + '/share').then(function () { app.toast('Sharing stopped; the old link no longer works'); });
        }
      });
    }, function (err) { app.toast(err.message); });
  };

  // ================================================================ share import
  X.share = function (token) {
    document.title = 'Shared dashboard · Ctrl-';
    var root = page('<p class="muted">Loading…</p>', true);
    U.api('GET', '/api/shares/' + encodeURIComponent(token)).then(function (res) {
      var d = res.dashboard;
      root.innerHTML = '<h1>' + U.icon(d.icon) + ' ' + U.esc(d.name) + '</h1>' +
        '<div class="card"><p><b>' + U.esc(res.from) + '</b> shared this dashboard with you: ' + d.tiles.length + ' tiles, ' + d.columns + ' columns.</p>' +
        '<p class="muted small">You get your own copy. Device tiles work if you have the same SmartThings location connected; calendars, mail and Spotify tiles need your own accounts.</p>' +
        (res.linked ? '<label class="check"><input type="checkbox" id="sh-linked" checked><span>Also copy the ' + res.linked + ' dashboard' + (res.linked > 1 ? 's' : '') + ' it links to</span></label>' : '') +
        '<div class="btn-row mt"><button class="btn primary" type="button" id="sh-copy">' + U.icon('download') + 'Add a copy to my dashboards</button> <a class="btn ghost" href="#/">Cancel</a></div></div>';
      U.$('#sh-copy', root).addEventListener('click', function () {
        var linked = U.$('#sh-linked', root);
        U.api('POST', '/api/shares/' + encodeURIComponent(token) + '/copy', { includeLinked: !!(linked && linked.checked) }).then(function (r) {
          app.loadMe().then(function () {
            app.toast('Added ' + r.count + ' dashboard' + (r.count > 1 ? 's' : ''));
            location.hash = '#/d/' + encodeURIComponent(r.id);
          });
        }, function (err) { app.toast(err.message); });
      }, false);
    }, function (err) {
      root.innerHTML = '<h1>Shared dashboard</h1><p class="error">' + U.esc(err.message) + '</p><a class="btn" href="#/">Back</a>';
    });
  };

  // Everything is loaded: start the app.
  CD.boot();
})();
