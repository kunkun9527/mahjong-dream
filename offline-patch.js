/* Offline single-player patch for Mahjong Dream: the game WebSocket connects to the local service (or to the in-page backend
   on static hosting, see web-host.js), and all external network requests are blocked. */
(function () {
  'use strict';

  // Directory of game.html; static hosting may serve the game under a sub-path such as /mahjong-dream/.
  var DEBUG = new URLSearchParams(location.search).get('mjDebug') === '1';
  var BASE = location.href.split(/[?#]/)[0].replace(/[^/]*$/, '');
  var LOCAL_WS = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws' + location.search;
  function localUrl(value) {
    if (!value || /^(data:|blob:|about:)/i.test(String(value))) return true;
    try { return new URL(String(value), location.href).origin === location.origin; }
    catch (e) { return false; }
  }
  // The derived manifest selects the settlement-title and voice fixes (ADR 0010/0011).
  var ASSET_ROOT = '/StreamingAssets/';
  var assetBase = new URL('StreamingAssets/', BASE);
  var DERIVED_ASSETS = { '/StreamingAssets/Bundles/versions.json': 'StreamingAssets/Bundles/versions.mj.json' };
  function localAssetUrl(value) {
    try {
      var parsed = new URL(String(value), location.href);
      var path = parsed.pathname;
      if (parsed.origin === assetBase.origin && path.indexOf(assetBase.pathname) === 0) {
        path = ASSET_ROOT + path.slice(assetBase.pathname.length);
      }
      if (path.indexOf(ASSET_ROOT) === 0) {
        return new URL((DERIVED_ASSETS[path] || path.slice(1)) + parsed.search, BASE).href;
      }
    } catch (e) { /* block below */ }
    return null;
  }
  function emptyResponse() {
    return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }

  var stats = { sent: 0, recv: 0, frames: [] };
  function recordFrame(frame) {
    stats.frames.push(frame);
    if (stats.frames.length > 200) stats.frames.shift();
  }
  // ---------------- Interface language ----------------
  // English is the first-run default; Unity's saved LanguageID takes precedence afterward.
  var requestedLanguage = 'en-US';
  if (requestedLanguage) {
    ['language', 'userLanguage'].forEach(function (key) {
      try { Object.defineProperty(navigator, key, { configurable: true, get: function () { return requestedLanguage; } }); }
      catch (e) { /* Ignore in read-only environments */ }
    });
    try { Object.defineProperty(navigator, 'languages', { configurable: true, get: function () { return [requestedLanguage]; } }); }
    catch (e) { /* Ignore in read-only environments */ }
  }

  window.__mjmock = {
    stats: stats,
    url: LOCAL_WS,
    inproc: false,
    server: null,
    // Manual trigger for the reconnect banner: __mjmock.reconnect.show('...') / .hide()
    reconnect: { show: function (t) { rcShow(t || 'Reconnecting…'); rc.stage = 'sync'; rc.openedAt = Date.now(); }, hide: rcHide, root: function () { return rc.root; } },
    exportLogs: function () { return window.__mjHost.downloadLogs(); },
    dump: function (n) { return stats.frames.slice(-(n || 20)); }
  };

  // ---------------- Reconnect banner ----------------
  // After a drop the client blocks its own UI while it re-syncs the match, so the player just sees dead clicks;
  // this banner says what is happening and for how long. It never takes pointer events, so it cannot block the game.
  var rc = { stage: 'idle', openedAt: 0, lastMsg: 0, burst: 0, hideTimer: null, clockTimer: null, root: null, textEl: null, secEl: null, since: 0 };
  function rcBuild() {
    if (rc.root) return rc.root;
    var css = document.createElement('style');
    css.textContent = '@keyframes mj-reconnect-spin{to{transform:rotate(360deg)}}';
    (document.head || document.documentElement).appendChild(css);
    var root = document.createElement('div');
    root.id = 'mj-reconnect';
    root.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;display:none;align-items:center;justify-content:center;'
      + 'background:rgba(0,0,0,.42);z-index:2147483000;pointer-events:none;color:#fff;'
      + 'font:16px/1.6 system-ui,"Microsoft YaHei",sans-serif';
    var box = document.createElement('div');
    box.style.cssText = 'background:rgba(20,20,26,.92);border:1px solid rgba(255,255,255,.18);border-radius:12px;'
      + 'padding:18px 28px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.5);min-width:250px';
    var spin = document.createElement('div');
    spin.style.cssText = 'width:20px;height:20px;margin:0 auto 10px;border:2px solid rgba(255,255,255,.25);'
      + 'border-top-color:#7cc4ff;border-radius:50%;animation:mj-reconnect-spin .8s linear infinite';
    rc.textEl = document.createElement('div');
    rc.secEl = document.createElement('div');
    rc.secEl.style.cssText = 'opacity:.6;font-size:13px;margin-top:4px';
    box.appendChild(spin);
    box.appendChild(rc.textEl);
    box.appendChild(rc.secEl);
    var exportButton = document.createElement("button");
    exportButton.textContent = "Export diagnostics";
    exportButton.style.cssText = "pointer-events:auto;margin-top:12px;padding:5px 12px;cursor:pointer";
    exportButton.onclick = function () { window.__mjHost.downloadLogs().catch(function (error) { console.error("[offline] log export failed", error); }); };
    box.appendChild(exportButton);
    root.appendChild(box);
    (document.body || document.documentElement).appendChild(root);
    rc.root = root;
    return root;
  }
  function rcShow(text) {
    rcBuild();
    rc.root.style.display = 'flex';
    rc.textEl.textContent = text;
    rc.since = Date.now();
    if (!rc.clockTimer) {
      rc.clockTimer = setInterval(function () {
        var s = Math.round((Date.now() - rc.since) / 1000);
        rc.secEl.textContent = s >= 1 ? 'Waited ' + s + ' seconds' : '';
      }, 500);
    }
  }
  function rcHide() {
    if (rc.hideTimer) { clearTimeout(rc.hideTimer); rc.hideTimer = null; }
    if (rc.clockTimer) { clearInterval(rc.clockTimer); rc.clockTimer = null; }
    rc.stage = 'idle'; rc.burst = 0;
    if (rc.root) rc.root.style.display = 'none';
  }
  function rcLater(ms) {
    if (rc.hideTimer) clearTimeout(rc.hideTimer);
    rc.hideTimer = setTimeout(function () {
      if (window.__mjClock && window.__mjClock.status().recovery) return;
      rcHide();
    }, ms);
  }
  // One banner per game socket: close -> "reconnecting", open -> "restoring", the replay burst ending -> hide.
  function watchGameSocket(ws) {
    var opened = false;
    ws.addEventListener('open', function () {
      if (ws !== gameSocket || opened) return;
      opened = true;
      if (rc.stage !== 'down') return;
      rc.stage = 'sync'; rc.openedAt = Date.now(); rc.lastMsg = 0; rc.burst = 0;
      rcShow('Reconnected, restoring match…');
      rcLater(4000);   // no replay frames at all (the hand already ended): hide once the handshake has surely passed
    });
    ws.addEventListener('close', function () {
      if (ws !== gameSocket || !opened) return;
      opened = false;
      rc.stage = 'down';
      rcShow('Connection lost, reconnecting…');
      if (rc.hideTimer) clearTimeout(rc.hideTimer);
      rc.hideTimer = setTimeout(function () {
        rc.hideTimer = null;
        if (rc.stage === "down") { rc.textEl.textContent = "Still not connected, retrying; export diagnostics to investigate"; console.warn("[offline] disconnected for over 20 seconds"); }
      }, 20000);
    });
    ws.addEventListener('message', function () {
      if (ws !== gameSocket || rc.stage !== 'sync') return;
      if (window.__mjClock && window.__mjClock.status().recovery) return;
      var now = Date.now();
      if (now - rc.openedAt > 12000) { rcHide(); return; }
      if (now - rc.lastMsg > 400) rc.burst = 0;
      rc.lastMsg = now;
      rc.burst++;
      // The resync replays this hand's frames back to back (a few ms apart); once that burst ends the table is rebuilt.
      if (rc.burst >= 3) rcLater(900);
    });
  }

  // ---------------- WebSocket hijack ----------------
  var clientInstance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  var NativeWS = window.WebSocket;
  var gameSocket = null;
  var gameSocketSerial = 0;
  // Retain only code locations, never arbitrary close reasons, URLs or payloads.
  function closeSites() {
    return String(new Error().stack || '').split('\n').slice(3, 11).flatMap(function (line) {
      return line.match(/wasm-function\[\d+\](?::0x[0-9a-f]+)?|(?:offline-patch\.js|server\.js|clock-bridge\.js|mj-h5\.framework\.js(?:\.unityweb)?):\d+:\d+/gi) || [];
    });
  }
  function PatchedWS(url, protocols) {
    var isGame = /riichiproxy|mahjongproxy|riichi_proxy/i.test(String(url));
    var target = isGame ? LOCAL_WS : url;
    if (!isGame && !localUrl(url)) throw new Error('Offline mode blocked external WebSocket: ' + url);
    var InPage = isGame && window.__mjHostMode !== 'node' && window.__mj && window.__mj.server && window.__mj.server.FakeWebSocket;
    if (isGame && window.__mjHostMode !== 'node' && !InPage) throw new Error('Offline in-page backend is not ready');
    var Socket = InPage || NativeWS;
    var ws = protocols === undefined ? new Socket(target) : new Socket(target, protocols);
    var serial = isGame ? ++gameSocketSerial : null;
    var closeCalled = false;
    if (isGame) {
      var close = ws.close.bind(ws);
      ws.close = function (code, reason) {
        if (ws.readyState <= 1) {
          closeCalled = true;
          console.log('[offline] game close requested ' + JSON.stringify({
            connection: serial, current: ws === gameSocket, readyState: ws.readyState,
            code: Number.isInteger(code) ? code : null, unityBye: reason === 'Bye!',
            hidden: !!document.hidden, sites: closeSites(),
          }));
        }
        return close.apply(null, arguments);
      };
    }
    ws.binaryType = 'arraybuffer';
    var _send = ws.send.bind(ws);
    ws.send = function (d) {
      stats.sent++;
      recordFrame({ dir: 'send', len: d && d.byteLength || 0, t: Date.now() });
      return _send(d);
    };
    ws.addEventListener('message', function (e) {
      // Host-only clock sideband: consume before Unity sees the binary game protocol.
      if (isGame && typeof e.data === 'string' && window.__mjClock) {
        var packet;
        try { packet = JSON.parse(e.data); } catch (_) { packet = null; }
        if (packet && Object.prototype.hasOwnProperty.call(packet, 'mjSync')) {
          e.stopImmediatePropagation();
          window.__mjClock.synchronize(packet.mjSync, ws);
          return;
        }
        if (packet && Object.prototype.hasOwnProperty.call(packet, 'mjClock')) {
          e.stopImmediatePropagation();
          if (gameSocket === ws) window.__mjClock.accept(packet.mjClock);
          return;
        }
      }
      stats.recv++;
      recordFrame({ dir: 'recv', len: e.data && e.data.byteLength || 0, t: Date.now() });
    });
    ws.addEventListener('open', function () {
      if (isGame) ws.send(JSON.stringify({ mjClientId: clientInstance }));
      if (isGame) console.log('[offline] game WS connected', InPage ? 'in-page backend' : LOCAL_WS.split('?')[0], 'connection=' + serial);
    });
    ws.addEventListener('error', function (e) { console.warn('[offline] WS error', e.message || 'transport-error'); });
    ws.addEventListener('close', function (e) {
      if (window.__mjClock) window.__mjClock.disconnect(ws);
      console.log('[offline] WS closed', JSON.stringify({ code: e.code, reason: e.reason, wasClean: e.wasClean,
        connection: serial, closeCalled: closeCalled, sent: stats.sent, recv: stats.recv }));
    });
    if (isGame) {
      gameSocket = ws;
      if (window.__mjClock) window.__mjClock.connect(ws);
      watchGameSocket(ws);
    }
    return ws;
  }
  PatchedWS.prototype = NativeWS.prototype;
  PatchedWS.CONNECTING = 0; PatchedWS.OPEN = 1;
  PatchedWS.CLOSING = 2; PatchedWS.CLOSED = 3;
  // FakeWebSocket is not an instance of the native WebSocket; this keeps instanceof working
  try {
    Object.defineProperty(PatchedWS, Symbol.hasInstance, {
      value: function (o) {
        var Fake = window.__mj && window.__mj.server && window.__mj.server.FakeWebSocket;
        return o instanceof NativeWS || (!!Fake && o instanceof Fake);
      }
    });
  } catch (e) { /* Ignore on old browsers */ }
  window.WebSocket = PatchedWS;

  // ---------------- fetch hijack ----------------
  var nativeFetch = window.fetch && window.fetch.bind(window);
  if (nativeFetch) {
    window.fetch = function (input, init) {
      var url = (typeof input === 'string') ? input : (input && input.url) || String(input);
      var assetUrl = localAssetUrl(url);
      if (assetUrl) return nativeFetch(assetUrl, init);
      if (!localUrl(url)) {
        if (DEBUG) console.log('[offline] intercepted external fetch:', url);
        return emptyResponse();
      }
      return nativeFetch(input, init);
    };
  }

  // ---------------- XHR hijack ----------------
  var open = XMLHttpRequest.prototype.open;
  var setRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (m, u) {
    var args = Array.prototype.slice.call(arguments);
    var assetUrl = localAssetUrl(u);
    this._mjOfflineBlocked = !assetUrl && !localUrl(u);
    this._mjAsset = !!assetUrl;
    if (assetUrl) {
      args[1] = assetUrl;
    } else if (this._mjOfflineBlocked) {
      if (DEBUG) console.log('[offline] intercepted external XHR:', u);
      args[1] = BASE + 'mock/empty.json';
    }
    return open.apply(this, args);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (String(name).toLowerCase() === 'range') {
      if (this._mjOfflineBlocked) return;
      // The game asks for StreamingAssets with "Range: bytes=0-" (the whole file). Dropping it keeps the request a plain
      // GET, so the browser HTTP cache can serve the bundle on later visits instead of downloading it again.
      if (this._mjAsset && /^bytes=0-$/i.test(String(value).trim())) return;
    }
    return setRequestHeader.call(this, name, value);
  };

  // ---------------- External <script> interception ----------------
  var setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (k, v) {
    if (this.tagName === 'SCRIPT' && k === 'src' && !localUrl(v)) {
      if (DEBUG) console.log('[offline] intercepted script:', v);
      return;
    }
    return setAttr.apply(this, arguments);
  };
  var srcDesc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
  if (srcDesc && srcDesc.set) {
    Object.defineProperty(HTMLScriptElement.prototype, 'src', {
      get: srcDesc.get,
      set: function (v) {
        if (!localUrl(v)) {
          if (DEBUG) console.log('[offline] intercepted script.src:', v);
          return;
        }
        srcDesc.set.call(this, v);
      },
      configurable: true
    });
  }

  if (DEBUG) console.log('[offline] patch loaded');

  // ---------------- Safe override of webGLPluginHelper.getUrlParams ----------------
  // framework.js's implementation does split('?')[1] when the URL has no '?', getting undefined, and then split('&') blows up;
  // we reimplement it with URLSearchParams and install it at every possible mount point.
  function safeGetUrlParams() {
    try {
      var qs = window.location.search;
      var u = new URLSearchParams(qs);
      var obj = {};
      u.forEach(function (v, k) { obj[k] = v; });
      // Also reads parameters from the hash
      var h = window.location.hash || '';
      if (h.indexOf('?') >= 0) {
        new URLSearchParams(h.split('?')[1]).forEach(function (v, k) {
          if (!(k in obj)) obj[k] = v;
        });
      }
      return obj;
    } catch (e) {
      console.warn('[offline] safeGetUrlParams failed', e);
      return {};
    }
  }
  function patchHelper(helper) {
    if (!helper || typeof helper.getUrlParams !== 'function') return false;
    if (helper.__patched) return true;
    helper.__patched = true;
    helper.getUrlParams = safeGetUrlParams;
    if (DEBUG) console.log('[offline] patched webGLPluginHelper.getUrlParams');
    return true;
  }
  // Polling: framework.js loads asynchronously, so wait until Module/webGLPluginHelper appears
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    var done = false;
    // Common mount points
    var candidates = [window, window.Module, window.unityInstance, window.QuickService];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!c || !Object.prototype.hasOwnProperty.call(c, 'webGLPluginHelper')) continue;
      if (patchHelper(c.webGLPluginHelper)) done = true;
      }
    if (done || tries > 600) clearInterval(timer);  // At most 60 seconds
  }, 100);
})();
