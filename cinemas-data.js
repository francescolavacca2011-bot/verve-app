/* Verve · Dati cinema italiani.
   Elenco iniziale verificato (verve-cinemas.json, 1.360 cinema da OpenStreetMap, 20 regioni)
   + caricatore automatico per regione (Overpass, cache locale) per integrare/aggiornare i cinema. */
(function () {
  "use strict";

  var DATA_URL = "verve-cinemas.json";
  var CACHE_PREFIX = "verve_cinemas_region_v2_";
  var CACHE_TTL = 24 * 60 * 60 * 1000;
  var ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
  ];
  var REGIONS = [
    { code: "PIE", name: "Piemonte", iso: "IT-21", bbox: [44.061, 6.627, 46.464, 9.214] },
    { code: "VDA", name: "Valle d'Aosta/Vallée d'Aoste", iso: "IT-23", bbox: [45.467, 6.802, 45.988, 7.94] },
    { code: "LIG", name: "Liguria", iso: "IT-42", bbox: [43.776, 7.495, 44.676, 10.07] },
    { code: "LOM", name: "Lombardia", iso: "IT-25", bbox: [44.68, 8.498, 46.635, 11.428] },
    { code: "TAA", name: "Trentino-Alto Adige/Südtirol", iso: "IT-32", bbox: [45.673, 10.386, 47.092, 12.478] },
    { code: "VEN", name: "Veneto", iso: "IT-34", bbox: [44.793, 10.624, 46.68, 13.102] },
    { code: "FVG", name: "Friuli-Venezia Giulia", iso: "IT-36", bbox: [45.581, 12.321, 46.648, 13.919] },
    { code: "EMR", name: "Emilia-Romagna", iso: "IT-45", bbox: [43.732, 9.198, 45.139, 12.754] },
    { code: "MAR", name: "Marche", iso: "IT-57", bbox: [42.687, 12.185, 43.97, 13.916] },
    { code: "TOS", name: "Toscana", iso: "IT-52", bbox: [42.238, 9.687, 44.473, 12.371] },
    { code: "UMB", name: "Umbria", iso: "IT-55", bbox: [42.364, 11.892, 43.617, 13.264] },
    { code: "LAZ", name: "Lazio", iso: "IT-62", bbox: [40.785, 11.45, 42.838, 14.028] },
    { code: "CAM", name: "Campania", iso: "IT-72", bbox: [39.99, 13.762, 41.507, 15.806] },
    { code: "ABR", name: "Abruzzo", iso: "IT-65", bbox: [41.682, 13.019, 42.895, 14.783] },
    { code: "MOL", name: "Molise", iso: "IT-67", bbox: [41.364, 13.941, 42.07, 15.162] },
    { code: "PUG", name: "Puglia", iso: "IT-75", bbox: [39.791, 14.934, 42.226, 18.52] },
    { code: "BAS", name: "Basilicata", iso: "IT-77", bbox: [39.895, 15.335, 41.14, 16.867] },
    { code: "CAL", name: "Calabria", iso: "IT-78", bbox: [37.916, 15.63, 40.144, 17.207] },
    { code: "SIC", name: "Sicilia", iso: "IT-82", bbox: [35.493, 11.926, 38.818, 15.653] },
    { code: "SAR", name: "Sardegna", iso: "IT-88", bbox: [38.859, 8.133, 41.313, 9.828] }
  ];
  var CHAINS = [
    [/\buci\b/i, "https://www.ucicinemas.it/"],
    [/the\s*space/i, "https://www.thespacecinema.it/"],
    [/notorious/i, "https://www.notoriouscinemas.it/"],
    [/multicinema/i, "https://multicinema.it/"],
    [/movie\s*planet/i, "https://movieplanetgroup.it/"],
    [/arcadia/i, "https://arcadiacinema.com/"],
    [/ferrero/i, "https://www.ferrerocinemas.it/"],
    [/cinelandia/i, "https://www.cinelandia.it/"],
    [/eplanet/i, "https://www.eplanetcinemas.it/"]
  ];

  var data = []; // esportato come window.cinemasData (array stabile, aggiornato in place)
  var byId = {};
  var nameBuckets = new Map();
  var listeners = [];
  var initialPromise = null;
  var regionPromises = {};
  var autoTried = {};

  function isNum(n) { return typeof n === "number" && isFinite(n); }
  function normName(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, ""); }
  function norm(s) { return String(s == null ? "" : s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }

  function cleanUrl(u) {
    if (!u) return "";
    u = String(u).trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) {
      if (/^www\.|^[a-z0-9-]+\.[a-z]{2,}/i.test(u)) u = "https://" + u; else return "";
    }
    try {
      var url = new URL(u);
      if (!/^https?:$/.test(url.protocol)) return "";
      return url.href;
    } catch (e) { return ""; }
  }

  function chainSite(name) {
    for (var i = 0; i < CHAINS.length; i++) if (CHAINS[i][0].test(name)) return CHAINS[i][1];
    return "";
  }

  function normalizeRecord(r) {
    if (!r) return null;
    var name = String(r.name || r.n || "").trim();
    var lat = Number(r.lat != null ? r.lat : r.a);
    var lng = Number(r.lng != null ? r.lng : (r.o != null ? r.o : r.lon));
    if (!name || !isNum(lat) || !isNum(lng)) return null;
    if (lat < 35 || lat > 48 || lng < 6 || lng > 19) return null;
    var hours = String(r.opening_hours || r.hours || r.h || "").trim();
    if (/^verifica\b/i.test(hours)) hours = "";
    var website = cleanUrl(r.website || r.w || "");
    var tickets = cleanUrl(r.ticketsUrl || r.tickets || "");
    if (!website && !tickets) {
      var c = chainSite(name);
      if (c) { website = c; tickets = c; }
    }
    if (!tickets) tickets = website;
    if (!website) website = tickets;
    return {
      id: String(r.id || ("osm-" + lat.toFixed(5) + "-" + lng.toFixed(5))),
      name: name,
      region: String(r.region || ""),
      city: String(r.city || r.c || ""),
      address: String(r.address || r.ad || ""),
      lat: lat,
      lng: lng,
      opening_hours: hours,
      hours: hours,
      website: website,
      ticketsUrl: tickets,
      verified: !!r.verified
    };
  }

  function distanceMeters(a, b) {
    var R = 6371000, toRad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * toRad, dLon = (b.lng - a.lng) * toRad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function bucketAdd(rec) {
    var key = normName(rec.name);
    var list = nameBuckets.get(key);
    if (!list) { list = []; nameBuckets.set(key, list); }
    list.push(rec);
  }

  function findNearDuplicate(rec) {
    var list = nameBuckets.get(normName(rec.name));
    if (!list) return null;
    for (var i = 0; i < list.length; i++) {
      var other = list[i];
      if (other !== rec && distanceMeters(other, rec) < 150) return other;
    }
    return null;
  }

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](data); } catch (e) {}
    }
  }

  function mergeRecords(records) {
    var added = 0, updated = 0;
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (!rec || !rec.name) continue;
      if (!rec.id || byId[rec.id]) rec = normalizeRecord(rec);
      if (!rec) continue;
      var existing = byId[rec.id] || findNearDuplicate(rec);
      if (existing) {
        var changed = false;
        if (!existing.website && rec.website) { existing.website = rec.website; changed = true; }
        if (!existing.ticketsUrl && rec.ticketsUrl) { existing.ticketsUrl = rec.ticketsUrl; changed = true; }
        if (!existing.opening_hours && rec.opening_hours) { existing.opening_hours = rec.opening_hours; existing.hours = rec.opening_hours; changed = true; }
        if (!existing.city && rec.city) { existing.city = rec.city; changed = true; }
        if (!existing.address && rec.address) { existing.address = rec.address; changed = true; }
        if (!existing.region && rec.region) { existing.region = rec.region; changed = true; }
        if (changed) updated++;
        continue;
      }
      byId[rec.id] = rec;
      data.push(rec);
      bucketAdd(rec);
      added++;
    }
    if (added || updated) notify();
    return { added: added, updated: updated };
  }

  /* ---------- Elenco iniziale ---------- */

  function loadInitial() {
    if (initialPromise) return initialPromise;
    initialPromise = fetch(DATA_URL, { cache: "force-cache" }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (raw) {
      var rows = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.cinemas) ? raw.cinemas : []);
      data.length = 0;
      byId = {};
      nameBuckets = new Map();
      for (var i = 0; i < rows.length; i++) {
        var rec = normalizeRecord(rows[i]);
        if (!rec || byId[rec.id]) continue;
        byId[rec.id] = rec;
        data.push(rec);
        bucketAdd(rec);
      }
      notify();
      return data;
    }).catch(function (err) {
      initialPromise = null;
      throw err;
    });
    return initialPromise;
  }

  /* ---------- Caricatore automatico per regione ---------- */

  function findRegion(key) {
    if (!key) return null;
    var k = String(key).trim().toLowerCase();
    for (var i = 0; i < REGIONS.length; i++) {
      var r = REGIONS[i];
      if (r.code.toLowerCase() === k || r.iso.toLowerCase() === k || r.name.toLowerCase() === k || norm(r.name) === norm(k)) return r;
    }
    return null;
  }

  function regionForPoint(lat, lng) {
    if (!isNum(lat) || !isNum(lng)) return null;
    var best = null, bestDist = Infinity;
    for (var i = 0; i < REGIONS.length; i++) {
      var r = REGIONS[i], b = r.bbox;
      if (lat < b[0] || lat > b[2] || lng < b[1] || lng > b[3]) continue;
      var cy = (b[0] + b[2]) / 2, cx = (b[1] + b[3]) / 2;
      var d = Math.pow(lat - cy, 2) + Math.pow(lng - cx, 2);
      if (d < bestDist) { bestDist = d; best = r; }
    }
    return best;
  }

  function readCache(code) {
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + code);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.records)) return null;
      return parsed;
    } catch (e) { return null; }
  }

  function writeCache(code, records) {
    try { localStorage.setItem(CACHE_PREFIX + code, JSON.stringify({ ts: Date.now(), records: records })); } catch (e) {}
  }

  function fromOsm(el, regionName) {
    if (!el) return null;
    var lat = typeof el.lat === "number" ? el.lat : (el.center && el.center.lat);
    var lng = typeof el.lon === "number" ? el.lon : (el.center && el.center.lon);
    if (!isNum(lat) || !isNum(lng)) return null;
    var t = el.tags || {};
    var name = String(t.name || t.brand || "").trim();
    if (!name) return null;
    var website = "";
    var keys = ["website", "contact:website", "website:it", "url", "brand:website", "operator:website"];
    for (var i = 0; i < keys.length; i++) { website = cleanUrl(t[keys[i]]); if (website) break; }
    if (!website) website = chainSite(name);
    var hours = String(t.opening_hours || "");
    return normalizeRecord({
      id: "osm-" + (el.type || "node") + "-" + el.id,
      name: name,
      region: regionName || "",
      city: t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:suburb"] || "",
      address: [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" "),
      lat: lat,
      lng: lng,
      opening_hours: hours,
      hours: hours,
      website: website,
      ticketsUrl: website
    });
  }

  function overpassQuery(bbox, timeoutMs) {
    var b = bbox.join(",");
    var q = "[out:json][timeout:20];(" +
      'node["amenity"="cinema"](' + b + ");" +
      'way["amenity"="cinema"](' + b + ");" +
      'relation["amenity"="cinema"](' + b + ");" +
      ");out center;";
    return new Promise(function (resolve, reject) {
      var idx = 0;
      var finished = false;
      var deadline = setTimeout(function () { if (!finished) { finished = true; reject(new Error("timeout")); } }, timeoutMs || 25000);
      function next() {
        if (finished) return;
        if (idx >= ENDPOINTS.length) { finished = true; clearTimeout(deadline); reject(new Error("endpoints failed")); return; }
        var endpoint = ENDPOINTS[idx++];
        var ctrl = null;
        try { ctrl = new AbortController(); } catch (e) {}
        var timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, 12000);
        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
          body: "data=" + encodeURIComponent(q),
          signal: ctrl ? ctrl.signal : undefined
        }).then(function (r) {
          clearTimeout(timer);
          if (!r.ok) throw new Error("http " + r.status);
          return r.text();
        }).then(function (txt) {
          if (finished) return;
          var json = JSON.parse(txt);
          finished = true;
          clearTimeout(deadline);
          resolve((json && json.elements) || []);
        }).catch(function () {
          clearTimeout(timer);
          if (!finished) next();
        });
      }
      next();
    });
  }

  function loadRegion(regionKey, opts) {
    opts = opts || {};
    var region = findRegion(regionKey);
    if (!region) return Promise.reject(new Error("Regione sconosciuta: " + regionKey));

    var cached = readCache(region.code);
    if (cached) mergeRecords(cached.records || []);
    if (cached && !opts.force && (Date.now() - cached.ts) < CACHE_TTL) {
      return Promise.resolve({ region: region, added: 0, updated: 0, total: (cached.records || []).length, cached: true });
    }
    if (regionPromises[region.code]) return regionPromises[region.code];

    regionPromises[region.code] = overpassQuery(region.bbox, 26000).then(function (els) {
      var recs = [];
      var b = region.bbox;
      for (var i = 0; i < els.length; i++) {
        var rec = fromOsm(els[i], region.name);
        if (!rec) continue;
        if (rec.lat < b[0] || rec.lat > b[2] || rec.lng < b[1] || rec.lng > b[3]) continue;
        recs.push(rec);
      }
      var res = mergeRecords(recs);
      writeCache(region.code, recs);
      delete regionPromises[region.code];
      return { region: region, added: res.added, updated: res.updated, total: recs.length, cached: false };
    }).catch(function (err) {
      delete regionPromises[region.code];
      throw err;
    });
    return regionPromises[region.code];
  }

  function expandAround(lat, lng) {
    var region = regionForPoint(lat, lng);
    if (!region || autoTried[region.code]) return Promise.resolve(null);
    autoTried[region.code] = true;
    return loadRegion(region.code).catch(function () { return null; });
  }

  function refreshAll(onProgress) {
    var results = [];
    var chain = Promise.resolve();
    REGIONS.forEach(function (region) {
      chain = chain.then(function () {
        return loadRegion(region.code, { force: true }).then(function (res) {
          results.push(res);
          if (typeof onProgress === "function") { try { onProgress(results.length, REGIONS.length, res); } catch (e) {} }
        }).catch(function (err) {
          results.push({ region: region, error: String(err && err.message || err) });
          if (typeof onProgress === "function") { try { onProgress(results.length, REGIONS.length, results[results.length - 1]); } catch (e) {} }
        });
      });
    });
    return chain.then(function () { return results; });
  }

  window.cinemasData = data;
  window.CinemasData = {
    regions: REGIONS,
    loadInitial: loadInitial,
    loadRegion: loadRegion,
    refreshAll: refreshAll,
    expandAround: expandAround,
    regionForPoint: regionForPoint,
    findRegion: findRegion,
    getAll: function () { return data; },
    getById: function (id) { return byId[id] || null; },
    getRegions: function () { return REGIONS.slice(); },
    normalizeRecord: normalizeRecord,
    onChange: function (fn) {
      if (typeof fn !== "function") return function () {};
      listeners.push(fn);
      return function () {
        var i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    }
  };
})();
