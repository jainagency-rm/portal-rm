/**
 * shim.js - replaces google.script.run for the GitHub Pages copy of the portal.
 * Screens are unchanged: they still call google.script.run.withSuccessHandler(..)[fn](..).
 *
 * - Reads (get*, list*, search*, dlGet*, dlInit) are kept on the phone and answered from there
 *   at once when fresh; they are refreshed in the background.
 * - On app open (and right after login) every known read is fetched once in the background,
 *   so screens open instantly afterwards. Reads a screen made before are remembered and fetched too.
 * - Writes (save, done, login ...) always go to the server; offline they fail with a clear
 *   message - never a fake success.
 * - Rate History: the whole data is kept on the phone and searched here (works fully offline).
 */
(function () {
  var API = window.PORTAL_API;
  var READ = /^(get|list|search|dlGet|dlInit)/;
  var OFFLINE_MSG = 'Network nahi hai. Network aane par dobara try karein.';
  var RATE_KEY = 'ja_rate_data', CACHE_PREFIX = 'ja_cache_', RECIPES = 'ja_recipes', TOK = '\u0000T';
  var FRESH_MS = 10 * 60 * 1000;     // reads younger than this are shown at once
  var REFRESH_MS = 60 * 1000;        // older than this: shown at once + refreshed in background
  var WAIT_MS = 5000;                // max wait for the server before falling back to the saved copy

  // Reads fetched on every app open. [fn, args after the token]
  var PRELOAD = [
    ['getMyChecklist', []], ['getInwardMasters', []], ['listInward', ['']], ['getRecentLog', ['']],
    ['getAllTasks', [{}]], ['listAbsences', []], ['dlInit', []], ['dlGetCancelled', []]
  ];

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function token() { return lsGet('ja_portal_token'); }
  function who() { return lsGet('ja_portal_name') || ''; }

  function note(msg) {
    var t = document.getElementById('toast'); if (!t) return;
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(note._t); note._t = setTimeout(function () { t.classList.add('hidden'); }, 2800);
  }

  function post(fn, args) {
    return fetch(API, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ fn: fn, args: args || [] })
    }).then(function (r) {
      if (!r.ok) throw { net: true };
      return r.json();
    }, function () { throw { net: true }; });
  }

  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej({ net: true, slow: true }); }, ms); })]);
  }

  /* ---------------- saved reads ---------------- */
  function plainArgs(args) { var t = token(); return (args || []).map(function (x) { return t && x === t ? TOK : x; }); }
  function realArgs(args) { var t = token(); return (args || []).map(function (x) { return x === TOK ? t : x; }); }
  function keyOf(fn, args) { return CACHE_PREFIX + who() + '|' + fn + '|' + JSON.stringify(plainArgs(args)); }
  function readSaved(key) {
    try { var o = JSON.parse(lsGet(key) || 'null'); return o && o.t ? o : null; } catch (e) { return null; }
  }

  function remember(fn, args) {
    if (/^(search|getRate)/.test(fn)) return;
    var list; try { list = JSON.parse(lsGet(RECIPES) || '[]'); } catch (e) { list = []; }
    var item = JSON.stringify([fn, plainArgs(args)]);
    list = list.filter(function (x) { return x !== item; });
    list.unshift(item);
    lsSet(RECIPES, JSON.stringify(list.slice(0, 40)));
  }

  var inflight = {};
  var dirtyAt = 0;                   // set after any save: saved reads older than this are not trusted
  /** One server read per key at a time; saves the answer on the phone. */
  function fetchRead(fn, args, key) {
    if (inflight[key]) return inflight[key];
    var p = post(fn, args).then(function (res) {
      if (!res.ok) throw new Error(res.error);
      lsSet(key, JSON.stringify({ t: Date.now(), d: res.data === undefined ? null : res.data }));
      return res.data;
    });
    inflight[key] = p;
    p.then(clear, clear);
    function clear() { delete inflight[key]; }
    return p;
  }

  function read(fn, args) {
    var key = keyOf(fn, args), saved = readSaved(key);
    remember(fn, args);
    if (saved) {
      var age = Date.now() - saved.t;
      if (!inflight[key] && saved.t > dirtyAt) {
        if (age > REFRESH_MS) fetchRead(fn, args, key).catch(function () {});
        return Promise.resolve(saved.d);
      }
      var p = fetchRead(fn, args, key);
      return withTimeout(p, WAIT_MS).catch(function (e) {
        if (e && !e.net) throw e;
        p.catch(function () {});
        if (!e.slow) note('Offline: saved data dikh raha hai');
        return saved.d;
      });
    }
    return fetchRead(fn, args, key).catch(function (e) { throw e && e.net ? new Error(OFFLINE_MSG) : e; });
  }

  function invoke(fn, args) {
    if (fn === 'getRateMeta') return rateData(args[0]).then(rateMeta);
    if (fn === 'searchRates') return rateData(args[0]).then(function (d) { return rateSearch(d, args[1] || {}); });
    if (READ.test(fn)) return read(fn, args);
    return post(fn, args).then(function (res) {
      if (!res.ok) throw new Error(res.error);
      dirtyAt = Date.now();            // a save changed data: next reads go to the server first
      if (fn === 'login' || fn === 'loginMobile') setTimeout(preloadAll, 300);
      return res.data;
    }, function () { throw new Error(OFFLINE_MSG); });
  }

  /* ---------------- load everything once on app open ---------------- */
  var preloading = false;
  function preloadAll() {
    var t = token();
    if (!t || preloading) return;
    preloading = true;
    var jobs = PRELOAD.map(function (j) { return [j[0], [t].concat(j[1])]; });
    var seen = {};
    jobs.forEach(function (j) { seen[JSON.stringify([j[0], plainArgs(j[1])])] = 1; });
    var learned; try { learned = JSON.parse(lsGet(RECIPES) || '[]'); } catch (e) { learned = []; }
    learned.forEach(function (s) {
      if (seen[s]) return; seen[s] = 1;
      try { var x = JSON.parse(s); jobs.push([x[0], realArgs(x[1])]); } catch (e) {}
    });
    var i = 0;
    function next() {                 // 4 at a time, so the server is not flooded
      if (i >= jobs.length) return Promise.resolve();
      var j = jobs[i++];
      return fetchRead(j[0], j[1], keyOf(j[0], j[1])).catch(function () {}).then(next);
    }
    rateData(t).catch(function () {});
    Promise.all([next(), next(), next(), next()]).then(function () { preloading = false; });
  }
  window.addEventListener('load', function () { setTimeout(preloadAll, 1500); });
  // A new version of the page reached the phone: reload once so it shows now, not on the next open.
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', function (e) {
    if (e.data === 'portal-updated' && !sessionStorage.getItem('ja_reloaded')) {
      try { sessionStorage.setItem('ja_reloaded', '1'); } catch (x) {}
      for (var k in localStorage) if (k.indexOf('ja_cache_') === 0 && k.indexOf('|getHome|') > 0) localStorage.removeItem(k);
      location.reload();
    }
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(preloadAll, 500); });

  /* ---------------- google.script.run replacement ---------------- */
  function runner(ok, fail) {
    return new Proxy({}, {
      get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return runner(f, fail); };
        if (name === 'withFailureHandler') return function (f) { return runner(ok, f); };
        if (name === 'withUserObject') return function () { return runner(ok, fail); };
        return function () {
          var args = Array.prototype.slice.call(arguments);
          invoke(String(name), args).then(function (d) { if (ok) ok(d); },
            function (e) { if (fail) fail(e instanceof Error ? e : new Error(String((e && e.message) || e))); });
        };
      }
    });
  }
  window.google = { script: { run: runner(null, null) } };

  /* ---------------- Rate History on the phone ---------------- */
  var mem = null, rateChecked = 0, rateInflight = null;
  function rateFetch(tok) {
    if (rateInflight) return rateInflight;
    rateInflight = post('getRateAll', [tok, mem ? mem.v : '']).then(function (res) {
      if (!res.ok) throw new Error(res.error);
      rateChecked = Date.now();
      if (!res.data.same) { mem = res.data; lsSet(RATE_KEY, JSON.stringify(mem)); }
      return mem;
    });
    rateInflight.then(done, done);
    function done() { rateInflight = null; }
    return rateInflight;
  }
  function rateData(tok) {
    if (!mem) { try { mem = JSON.parse(lsGet(RATE_KEY) || 'null'); } catch (e) { mem = null; } }
    if (mem) {                                       // phone copy at once; check for new data in background
      if (Date.now() - rateChecked > FRESH_MS) rateFetch(tok).catch(function () {});
      return Promise.resolve(mem);
    }
    return rateFetch(tok).catch(function (e) { throw e && e.net ? new Error(OFFLINE_MSG) : e; });
  }

  function isNighty(item) { var s = String(item || '').toUpperCase(); return s.indexOf('N-') === 0 || s.indexOf('NIGHTY') >= 0; }
  function sortIdx(names) {
    var order = names.map(function (n, i) { return i; }).sort(function (a, b) { return names[a].localeCompare(names[b]); });
    var newIdx = []; order.forEach(function (old, i) { newIdx[old] = i; });
    return { names: order.map(function (i) { return names[i]; }), map: newIdx };
  }

  /** Same shape as getRateMeta() on the server. */
  function rateMeta(d) {
    var b = sortIdx(d.b), s = sortIdx(d.s), it = sortIdx(d.i), seen = {}, combos = [];
    d.r.forEach(function (r) {
      var c = [b.map[r[2]], s.map[r[3]], it.map[r[4]]], k = c.join(',');
      if (!seen[k] && d.b[r[2]] && d.s[r[3]] && d.i[r[4]]) { seen[k] = 1; combos.push(c); }
    });
    return { buyers: b.names.filter(String), suppliers: s.names.filter(String), items: it.names.filter(String),
      combos: combos, rowCount: d.r.length };
  }

  /** Same result as searchRates() on the server. */
  function rateSearch(d, f) {
    var buyer = String(f.buyer || ''), supplier = String(f.supplier || ''), item = String(f.item || '');
    var cat = String(f.category || 'All');
    var words = String(f.text || '').toLowerCase().split(/\s+/).filter(function (w) { return w; });
    var list = d.r.filter(function (r) {
      var rb = d.b[r[2]], rs = d.s[r[3]], ri = d.i[r[4]];
      if (buyer && rb !== buyer) return false;
      if (supplier && rs !== supplier) return false;
      if (item && ri !== item) return false;
      if (cat === 'Nighty' && !isNighty(ri)) return false;
      if (cat === 'Others' && isNighty(ri)) return false;
      if (words.length) { var t = ri.toLowerCase(); for (var i = 0; i < words.length; i++) if (t.indexOf(words[i]) < 0) return false; }
      return true;
    });
    list.sort(function (a, b) { return a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0; });
    var good = list.filter(function (r) { return r[7] !== '' && r[7] > 0; });
    var rates = good.map(function (r) { return r[7]; });
    var sum = function (k) { return list.reduce(function (s, r) { return s + (Number(r[k]) || 0); }, 0); };
    var last = good[0];
    return {
      summary: { count: list.length, lastRate: last ? last[7] : '', lastDate: last ? last[1] : '',
        min: rates.length ? Math.min.apply(null, rates) : '', max: rates.length ? Math.max.apply(null, rates) : '',
        totalPcs: sum(5), totalQty: sum(6) },
      total: list.length,
      rows: list.slice(0, 300).map(function (r) {
        return { date: r[1], buyer: d.b[r[2]], supplier: d.s[r[3]], item: d.i[r[4]], pcs: r[5], qty: r[6], rate: r[7], billNo: r[8] };
      })
    };
  }
})();
