/* Page-side host. Static hosting: load the backend into this page and keep the profile in localStorage.
 * Node service: the backend runs in local/server.mjs; save-editor requests go to its /api/profile.
 * Both expose window.__mjHost = { mode, ready, request({ action, ... }) } for game.html and modifier.js. */
(function () {
  'use strict';

  var BACKEND = ['mock/proto.js', 'mock/data.js', 'mock/userdata.js', 'mock/riichi.js', 'mock/server.js'];
  // One github.io origin is shared by all of a user's project pages, so the key carries the project name.
  var STORAGE_KEY = 'mahjong-dream/profile';
  var LEGACY_KEY = 'mahjong-dream-snapshot/profile'; // before the project was renamed
  // Game records (mockjs/paipu.mjs) are too large for localStorage: one IndexedDB row per record, keyed by id.
  var PAIPU_DB = 'mahjong-dream', PAIPU_STORE = 'paipu';
  var mode = window.__mjHostMode === 'node' ? 'node' : 'browser';
  var debug = new URLSearchParams(location.search).get('mjDebug') === '1';
  var diagnosticLines = [], pendingLines = [], diagnosticTimer = null;
  var particleWarnings = new Set();
  var diagnosticFetch = window.fetch && window.fetch.bind(window);
  var diagnosticKey = 'mahjong-dream/diagnostics';
  try {
    var previous = JSON.parse(sessionStorage.getItem(diagnosticKey) || '[]');
    if (Array.isArray(previous)) diagnosticLines = previous.filter(function (line) { return typeof line === 'string' && line.length <= 2000; }).slice(-1000);
  } catch (_) { /* Storage may be disabled. Logging must not prevent boot. */ }
  function flushDiagnostics() {
    if (diagnosticTimer) clearTimeout(diagnosticTimer);
    diagnosticTimer = null;
    try { sessionStorage.setItem(diagnosticKey, JSON.stringify(diagnosticLines.slice(-1000))); } catch (_) { /* Keep the in-memory export available. */ }
    if (mode !== 'node' || !diagnosticFetch || !pendingLines.length) return;
    var batch = pendingLines.splice(0, 100);
    diagnosticFetch('api/diagnostics', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: batch }), keepalive: true
    }).catch(function () { /* The local ring remains exportable while disconnected. */ });
    if (pendingLines.length) diagnosticTimer = setTimeout(flushDiagnostics, 500);
  }
  ['log', 'warn', 'error'].forEach(function (name) {
    var original = console[name].bind(console);
    console[name] = function () {
      var args = Array.prototype.slice.call(arguments);
      original.apply(console, args);
      var first = String(args[0] || '');
      // Unity/SDK progress stays in DevTools, not the diagnostic file. Unknown warnings/errors stay visible.
      if (!debug && ((name === 'log' && !/^\[(?:riichi|hand|discard|meld|kan|win|draw|clock|human|timeout|client|claim|clock-request|reload|resync|request|mock|local|offline|clock-bridge|web-host|paipu)\]/.test(first))
        || /^warning: \d+ FS\.syncfs operations in flight at once, probably just doing extra work$/.test(first))) return;
      // Preserve the first asset warning, not one copy per particle emitter or reconnect.
      var meshWarning = name === 'warn' && /^No mesh data available for mesh ([^\n]+) on particle system [^\n]+\. Make sure Read\/Write Enabled is set in the importer to work on the particle system renderer\s*$/.exec(first);
      if (!debug && meshWarning) {
        if (particleWarnings.has(meshWarning[1])) return;
        if (particleWarnings.size >= 64) particleWarnings.delete(particleWarnings.values().next().value);
        particleWarnings.add(meshWarning[1]);
      }
      // Do not serialize arbitrary objects (which may contain whole saves or network payloads).
      var fields = args.map(function (arg) {
        return arg && arg.stack ? String(arg.stack) : String(arg);
      });
      var message = fields.shift() || '';
      var next = 0;
      if (typeof args[0] === 'string' && fields.length) {
        message = message.replace(/%[%sdif]/g, function (token) {
          if (token === '%%') return '%';
          return next < fields.length ? fields[next++] : token;
        });
      }
      var line = (new Date().toISOString() + ' [' + name + '] ' +
        [message].concat(fields.slice(next)).join(' ')).slice(0, 2000);
      diagnosticLines.push(line);
      if (diagnosticLines.length > 5000) diagnosticLines.shift();
      if (mode === 'node') {
        pendingLines.push(line);
        if (pendingLines.length > 1000) pendingLines.shift();
      }
      if (!diagnosticTimer) diagnosticTimer = setTimeout(flushDiagnostics, 500);
    };
  });
  window.addEventListener('error', function (event) {
    console.error('[frontend-error]', event.message || 'resource-load', event.filename || event.target?.src || '', event.lineno || 0, event.error || '');
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    console.error('[unhandledrejection]', event.reason);
  });
  window.addEventListener('pagehide', flushDiagnostics);
  function downloadLogs() {
    var server = mode === 'node' && diagnosticFetch ? diagnosticFetch('api/diagnostics').then(function (response) {
      if (!response.ok) throw new Error('Log export HTTP ' + response.status);
      return response.text();
    }).catch(function (error) { return '[server logs unavailable] ' + error.message; }) : Promise.resolve('');
    return server.then(function (serverText) {
      // Node has already persisted uploaded page lines; append only the not-yet-uploaded/local remainder.
      var pageLines = mode === 'node' ? diagnosticLines.filter(function (line) { return serverText.indexOf(JSON.stringify(line)) === -1; }) : diagnosticLines;
      var text = 'Mahjong Dream diagnostics; host=' + mode + '\n' + serverText + '\n[page]\n' + pageLines.join('\n');
      var url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      var link = document.createElement('a');
      link.href = url;
      link.download = 'mahjong-diagnostics-' + Date.now() + '.log';
      link.click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      return text;
    });
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.onload = resolve;
      script.onerror = function () { reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(script);
    });
  }

  function idbRequest(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  /** Open the game-record database; resolves to { db, entries } or, when IndexedDB is unavailable, { db: null, entries: [] }. */
  function openPaipu() {
    var opened = new Promise(function (resolve, reject) {
      var request = indexedDB.open(PAIPU_DB, 1), abandoned = false;
      request.onblocked = function () {
        // Another page may hold the older database indefinitely. Records must not block game boot.
        abandoned = true;
        reject(new Error('The game-record database is blocked by another connection'));
      };
      request.onupgradeneeded = function () {
        if (abandoned) request.transaction.abort();
        else request.result.createObjectStore(PAIPU_STORE, { keyPath: 'id' });
      };
      request.onsuccess = function () {
        if (abandoned) request.result.close();
        else resolve(request.result);
      };
      request.onerror = function () { reject(request.error); };
    });
    return opened.then(function (db) {
      return Promise.resolve().then(function () {
        return idbRequest(db.transaction(PAIPU_STORE, 'readonly').objectStore(PAIPU_STORE).getAll());
      }).then(function (entries) {
        return { db: db, entries: entries };
      }, function (error) {
        db.close();
        throw error;
      });
    }).catch(function (error) {
      console.warn('[web-host] Game records are unavailable in this browser; they will not be kept', error);
      return { db: null, entries: [] };
    });
  }

  function paipuWrite(db, change) {
    if (!db) return false; // In-memory play is available, but an editor must not acknowledge a durable record write.
    var transaction = db.transaction(PAIPU_STORE, 'readwrite');
    change(transaction.objectStore(PAIPU_STORE));
    return new Promise(function (resolve, reject) {
      transaction.oncomplete = function () { resolve(); };
      transaction.onerror = transaction.onabort = function () { reject(transaction.error); };
    });
  }

  function bootBrowser() {
    var paipuDb = null, paipuEntries = [];
    return BACKEND.reduce(function (chain, src) {
      return chain.then(function () { return loadScript(src); });
    }, Promise.resolve()).then(openPaipu).then(function (opened) {
      paipuDb = opened.db;
      paipuEntries = opened.entries;
    }).then(function () {
      var mj = window.__mj;
      var paipu = mj.host.createPaipuStore({
        entries: paipuEntries,
        save: function (entry) { return paipuWrite(paipuDb, function (store) { store.put(entry); }); },
        remove: function (id) { return paipuWrite(paipuDb, function (store) { store.delete(id); }); },
        log: function (line) { console.warn(line); },
      });
      mj.server.quiet(!debug);
      var host = null, timer = null, storage, savedRaw = null, raw = null, saveError = null;
      function storageFailed(error, message) {
        // Keep the loaded profile in memory, but never retry writes against a possibly changed save.
        if (saveError) return;
        saveError = new Error(message || 'Browser storage is unavailable. You can play, but your progress will not be saved.');
        if (error) console.warn('[web-host] ' + saveError.message, error);
        else console.warn('[web-host] ' + saveError.message);
        var notice = document.createElement('div');
        notice.id = 'mj-save-warning';
        notice.setAttribute('role', 'status');
        notice.textContent = saveError.message;
        notice.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483001;'
          + 'max-width:85vw;padding:6px 12px;border-radius:6px;background:#332516;color:#ffedc0;'
          + 'font:13px/1.4 system-ui,sans-serif;text-align:center;pointer-events:none';
        (document.body || document.documentElement).appendChild(notice);
      }
      try {
        storage = window.localStorage;
        savedRaw = raw = storage.getItem(STORAGE_KEY);
        if (!raw && (raw = storage.getItem(LEGACY_KEY))) {
          storage.setItem(STORAGE_KEY, raw);
          savedRaw = raw;
          storage.removeItem(LEGACY_KEY);
        }
      } catch (e) { storageFailed(e); }

      // Never replace an unreadable save unless its backup was actually saved.
      function backupCorrupt() {
        if (saveError || raw === null) return;
        try {
          storage.setItem(STORAGE_KEY + '.corrupt-' + Date.now(), raw);
          console.warn('[web-host] Save file corrupt; backed up and created a new profile');
        } catch (e) { storageFailed(e); }
      }
      function write(urgent) {
        clearTimeout(timer);
        timer = null;
        if (!saveError) {
          var next = JSON.stringify(host.snapshot());
          try {
            // A different page saved since we loaded or last saved. This page's in-memory profile is stale.
            if (storage.getItem(STORAGE_KEY) !== savedRaw) {
              storageFailed(null, 'Another tab changed the save. Reload this tab before saving again.');
            } else {
              storage.setItem(STORAGE_KEY, next);
              savedRaw = next;
            }
          } catch (e) { storageFailed(e); }
        }
        if (urgent && saveError) throw saveError;
      }
      // Match callbacks and every client message batch their writes; save-editor writes are immediate and may throw.
      function persist(urgent) {
        if (urgent) return write(true);
        // Batch from the first pending change so sustained traffic cannot starve checkpoints.
        if (saveError || timer !== null) return;
        timer = setTimeout(function () {
          try { write(); } catch (e) { console.error('[web-host] Save failed', e); }
        }, 300);
      }
      function createHost(saved) {
        return mj.host.createProfileHost(mj.server, mj.host.normalizeProfile(saved), {
          persist: persist,
          log: function (line) { console.log(line); },
          paipu: paipu,
        });
      }
      var changed, saved = null;
      try { if (raw) saved = JSON.parse(raw); }
      catch (e) { backupCorrupt(); }
      host = createHost(saved);
      try { changed = host.load(); }
      catch (e) {
        if (saved === null) throw e;
        // Valid JSON whose lobby data cannot be loaded.
        backupCorrupt();
        host = createHost(null);
        changed = host.load();
      }
      if (changed) write();
      // The first connection of this page picks up a match left by a reload (within the away limit) where it stopped.
      var resumePending = true, currentSession = null;
      window.__mjHost.humanClock = function () {
        return currentSession && currentSession.riichi && currentSession.riichi.engine
          ? currentSession.riichi.engine.humanClockState() : null;
      };
      mj.server.onSessionCreated = function (session) {
        currentSession = session;
        session.onHumanClock = function (clock) { if (window.__mjClock) window.__mjClock.accept(clock); };
        host.attach(session);
        if (!resumePending) return;
        resumePending = false;
        host.recoverMatch({ session: session }).catch(function (e) { console.error('[web-host] Failed to restore match', e); });
      };
      // Shop purchases, equipment and other lobby changes have no callback; save after each client message like the Node service.
      // Every message also proves the player is still here (the away clock of an unfinished match).
      var send = mj.server.FakeWebSocket.prototype.send;
      mj.server.FakeWebSocket.prototype.send = function () {
        host.touch();
        var result = send.apply(this, arguments);
        persist(false);
        return result;
      };
      window.addEventListener('pagehide', function () {
        if (host.touch() || timer) {
          try { write(); } catch (e) { console.error('[web-host] Save failed', e); }
        }
      });
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      // Away longer than the limit: the AI finishes the saved match before the game starts, so the lobby shows the result.
      return host.recoverMatch().then(function () { return host; }, function (e) {
        console.error('[web-host] Failed to auto-play previous match', e);
        return host;
      });
    });
  }

  var started = mode === 'node' ? Promise.resolve(null) : bootBrowser();
  started.catch(function (error) {
    console.error('[web-host] Startup failed', error);
    alert('Failed to start the offline game: ' + (error && error.message || error));
  });

  window.__mjHost = {
    mode: mode,
    downloadLogs: downloadLogs,
    diagnosticText: function () { return diagnosticLines.join("\n"); },
    ready: started.then(function () {}),
    request: function (body) {
      if (mode === 'browser') return started.then(function (host) { return host.handle(body); });
      return fetch('api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then(function (response) {
        return response.json().then(function (data) {
          if (!data.ok) throw new Error(data.error || ('HTTP ' + response.status));
          return data.result;
        });
      });
    },
  };
})();
