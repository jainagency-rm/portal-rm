/**
 * shim.js - replaces google.script.run for the GitHub Pages copy of the portal.
 * Screens are unchanged: they still call google.script.run.withSuccessHandler(..)[fn](..).
 *
 * Online : every call goes to the Apps Script web app (doPost in Api.gs).
 * Offline: "read" calls (get*, list*, search*, dlGet*, dlInit) answer from the last saved copy;
 *          "write" calls (save, done, login ...) fail with a clear message - never a fake success.
 * Rate History: the whole data is kept on the phone and searched here (works fully offline).
 */
(function () {
  var API = window.PORTAL_API;
  var READ = /^(get|list|search|dlGet|dlInit)/;
  var OFFLINE_MSG = 'Network nahi hai. Network aane par dobara try karein.';
  var RATE_KEY = 'ja_rate_data', CACHE_PREFIX = 'ja_cache_';

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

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
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej({ net: true }); }, ms); })]);
  }

  /** Cache key without the login token, but tied to the logged-in name. */
  function cacheKey(fn, args) {
    var tok = lsGet('ja_portal_token');
    var a = (args || []).map(function (x) { return tok && x === tok ? '' : x; });
    return CACHE_PREFIX + (lsGet('ja_portal_name') || '') + '|' + fn + '|' + JSON.stringify(a);
  }

  function invoke(fn, args) {
    if (fn === 'getRateMeta') return rateData(args[0]).then(rateMeta);
    if (fn === 'searchRates') return rateData(args[0]).then(function (d) { return rateSearch(d, args[1] || {}); });

    var read = READ.test(fn), key = read ? cacheKey(fn, args) : '';
    return post(fn, args).then(function (res) {
      if (!res.ok) throw new Error(res.error);
      if (read) lsSet(key, JSON.stringify(res.data === undefined ? null : res.data));
      return res.data;
    }, function () {
      var c = read ? lsGet(key) : null;
      if (c !== null) { note('Offline: saved data dikh raha hai'); return JSON.parse(c); }
      throw new Error(OFFLINE_MSG);
    });
  }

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
  var mem = null;
  function rateData(token) {
    if (!mem) { try { mem = JSON.parse(lsGet(RATE_KEY) || 'null'); } catch (e) { mem = null; } }
    var p = post('getRateAll', [token, mem ? mem.v : '']).then(function (res) {
      if (!res.ok) throw new Error(res.error);
      if (!res.data.same) { mem = res.data; lsSet(RATE_KEY, JSON.stringify(mem)); }
      return mem;
    });
    if (!mem) return p.catch(function (e) { throw e && e.net ? new Error(OFFLINE_MSG) : e; });
    var saved = mem;
    return withTimeout(p, 4000).catch(function (e) {
      if (e && !e.net) throw e;                      // real error (e.g. Not allowed)
      p.catch(function () {});                       // keep updating in the background
      note('Offline: rate data ' + saved.at + ' tak ka');
      return saved;
    });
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
