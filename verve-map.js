/* Verve · Mappa interattiva (Leaflet + cinema d'Italia + Overpass + OSRM). */
(function () {
  "use strict";

  var map = null;
  var userMarker = null;
  var userCircle = null;
  var userLoc = null;          // Posizione GPS reale (pallino stile Google Maps)
  var searchLoc = null;        // Centro cercato (città / via)
  var cinemas = [];            // Tutti i cinema d'Italia (da window.cinemasData)
  var cinemasLoaded = false;
  var cinemasLoading = false;
  var cinemasError = false;
  var foodVenues = [];         // Ristoranti e fast food vicini (Overpass)
  var foodKey = "";
  var foodLoading = false;
  var foodError = false;
  var foodRequestId = 0;
  var radius = 10000;
  var cinemaRadius = 40000;
  var activeCinemaRadius = 40000;
  var activeCinemaTotal = 0;
  var cinemaRadiusApplied = false;
  var visibleTotal = 0;
  var userAccuracy = null;
  var geoFailed = false;
  var MAX_CINEMA_PINS = 35;
  var MAX_CINEMA_DOTS = 60;
  var MAX_FOOD_MARKERS = 120;
  var catFilter = "cinema";    // cinema | restaurant
  var loadingCount = 0;
  var markerCache = {};
  var dotCache = {};
  var canvasRenderer = null;
  var visibleVenues = [];
  var currentSuggestions = [];
  var cinemaIndex = [];
  var cityIndex = [];
  var geocodeCache = {};
  var suggestSeq = 0;
  var suggestTimer = null;
  var searchSeq = 0;
  var selectedVenueId = null;
  var selectedVenue = null;
  var routeCache = new Map();
  var routeLayers = [];
  var routeSeq = 0;
  var routeActive = false;
  var statusCache = {};
  var leafletLoading = false;
  var locating = false;
  var locatingCbs = [];
  var moveTimer = null;
  var cinemaIcon = null;
  var foodIcon = null;
  var cinemasSubscribed = false;
  var pendingExpand = null;
  var ITALY_BOUNDS = [[36.4, 6.4], [47.2, 18.6]];

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function toast(m) {
    var t = $("toast");
    if (!t) return;
    t.textContent = m;
    t.classList.add("show");
    clearTimeout(window.__mapToastTimer);
    window.__mapToastTimer = setTimeout(function () { t.classList.remove("show"); }, 2200);
  }
  function fmtInt(n) { return Number(n || 0).toLocaleString("it-IT"); }

  function loadLeaflet(cb) {
    if (window.L) { cb(); return; }
    if (leafletLoading) {
      var t = setInterval(function () { if (window.L) { clearInterval(t); cb(); } }, 100);
      return;
    }
    leafletLoading = true;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.min.css";
    document.head.appendChild(link);
    var script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.min.js";
    script.onload = function () { leafletLoading = false; cb(); };
    script.onerror = function () { leafletLoading = false; toast("Impossibile caricare la mappa."); };
    document.head.appendChild(script);
  }

  function fetchWithTimeout(url, ms, opts) {
    opts = opts || {};
    var o = {};
    for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    var ctrl = null;
    try { ctrl = new AbortController(); } catch (e) {}
    if (ctrl) o.signal = ctrl.signal;
    var timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, ms);
    return fetch(url, o).then(function (r) {
      clearTimeout(timer);
      return r;
    }, function (e) {
      clearTimeout(timer);
      throw e;
    });
  }

  function haversine(a, b) {
    var R = 6371000;
    var toRad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * toRad;
    var dLon = (b.lon - a.lon) * toRad;
    var la1 = a.lat * toRad, la2 = b.lat * toRad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function fmtKm(m) {
    if (m == null) return "";
    if (m < 1000) return Math.max(10, Math.round(m / 10) * 10) + " m";
    return (m / 1000).toLocaleString("it-IT", { maximumFractionDigits: 1 }) + " km";
  }

  function fmtDuration(minutes) {
    minutes = Math.max(1, Math.round(minutes));
    if (minutes < 60) return minutes + " min";
    var h = Math.floor(minutes / 60), m = minutes % 60;
    return h + " h" + (m ? " " + m + " min" : "");
  }

  function norm(s) {
    return String(s == null ? "" : s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function cleanWebsite(u) {
    if (!u) return "";
    u = String(u).trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) {
      if (/^www\.|^[a-z0-9-]+\.[a-z]{2,}/i.test(u)) u = "https://" + u; else return "";
    }
    return u;
  }

  /* ---------- Orari di apertura ---------- */

  var DAY_CODES = { Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6, Su: 0 };
  var DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  var DAY_SHORT = ["Dom", "Lun", "Mar", "Mer", "Gio", "Ven", "Sab"];
  var DAY_ONLY_RE = /^(Mo|Tu|We|Th|Fr|Sa|Su)(\s*[-,]\s*(Mo|Tu|We|Th|Fr|Sa|Su))*$/i;
  var OPEN_UNKNOWN = { state: "unknown", label: "Verifica sul sito", detail: "" };

  function parseDayList(str) {
    if (/^(daily|everyday|24\/7)$/i.test(str)) return null;
    var days = {};
    var count = 0;
    String(str).split(",").forEach(function (tok) {
      tok = tok.trim();
      var m = tok.match(/^(Mo|Tu|We|Th|Fr|Sa|Su)\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su)$/);
      if (m) {
        var i = DAY_ORDER.indexOf(DAY_CODES[m[1]]), j = DAY_ORDER.indexOf(DAY_CODES[m[2]]);
        if (i >= 0 && j >= 0) {
          for (var k = i; ; k = (k + 1) % 7) {
            if (!days[DAY_ORDER[k]]) { days[DAY_ORDER[k]] = true; count++; }
            if (k === j) break;
          }
        }
        return;
      }
      var one = tok.match(/^(Mo|Tu|We|Th|Fr|Sa|Su)$/);
      if (one) {
        var d = DAY_CODES[one[1]];
        if (!days[d]) { days[d] = true; count++; }
      }
    });
    return count ? days : {};
  }

  function normalizeDayNames(raw) {
    return String(raw)
      .replace(/\b(lun|lunedì|lunedi)\b/gi, "Mo")
      .replace(/\b(mar|martedì|martedi)\b/gi, "Tu")
      .replace(/\b(mer|mercoledì|mercoledi)\b/gi, "We")
      .replace(/\b(gio|giovedì|giovedi)\b/gi, "Th")
      .replace(/\b(ven|venerdì|venerdi)\b/gi, "Fr")
      .replace(/\b(sab|sabato)\b/gi, "Sa")
      .replace(/\b(dom|domenica)\b/gi, "Su");
  }

  function parseOpeningRules(raw) {
    var rules = [];
    if (!raw) return rules;
    var s = normalizeDayNames(raw).replace(/\s+/g, " ").trim();
    if (/(^|[^0-9])24\/7([^0-9]|$)/.test(s)) { rules.push({ days: null, ranges: [[0, 1440]] }); return rules; }
    s.split(";").forEach(function (group) {
      group = group.trim();
      if (!group) return;
      var rawParts = group.split(",");
      var parts = [];
      for (var i = 0; i < rawParts.length; i++) {
        var p = rawParts[i].trim();
        if (!p) continue;
        if (DAY_ONLY_RE.test(p) && i + 1 < rawParts.length) {
          rawParts[i + 1] = p + "," + rawParts[i + 1].trim();
        } else {
          parts.push(p);
        }
      }
      var lastDays = null;
      parts.forEach(function (part) {
        var days = lastDays, rest = part;
        var dm = part.match(/^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+(.*)$/i);
        if (dm) {
          days = parseDayList(dm[1]);
          rest = dm[2];
          lastDays = days;
        }
        if (/^(off|closed)$/i.test(rest.trim())) return;
        if (days && Object.keys(days).length === 0) return;
        var ranges = [];
        var tre = /(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g;
        var tm;
        while ((tm = tre.exec(rest))) {
          var st = parseInt(tm[1], 10) * 60 + parseInt(tm[2], 10);
          var en = parseInt(tm[3], 10) * 60 + parseInt(tm[4], 10);
          if (st >= 1440) continue;
          if (en === 0) en = 1440;
          if (en <= st) en += 1440;
          ranges.push([st, en]);
        }
        if (ranges.length) rules.push({ days: days, ranges: ranges });
      });
    });
    return rules;
  }

  function rulesOpenAt(rules, date) {
    var day = date.getDay();
    var mins = date.getHours() * 60 + date.getMinutes();
    var yday = (day + 6) % 7;
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var todayOk = !r.days || !!r.days[day];
      var ydayOk = !r.days || !!r.days[yday];
      for (var j = 0; j < r.ranges.length; j++) {
        var st = r.ranges[j][0], en = r.ranges[j][1];
        if (en <= 1440) {
          if (todayOk && mins >= st && mins < en) return true;
        } else {
          if (todayOk && mins >= st) return true;
          if (ydayOk && mins < (en - 1440)) return true;
        }
      }
    }
    return false;
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function computeOpenInfo(hoursRaw) {
    var rules = parseOpeningRules(hoursRaw);
    if (!rules.length) return OPEN_UNKNOWN;
    var now = new Date();
    var nowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), 0, 0);
    var open = rulesOpenAt(rules, nowDate);
    var change = null;
    for (var k = 1; k <= 7 * 1440; k++) {
      var d = new Date(nowDate.getTime() + k * 60000);
      if (rulesOpenAt(rules, d) !== open) { change = d; break; }
    }
    var detail = "";
    if (change) {
      var dayNow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
      var dayCh = new Date(change.getFullYear(), change.getMonth(), change.getDate());
      var diffDays = Math.round((dayCh - dayNow) / 86400000);
      detail = (open ? "chiude alle " : "apre alle ") + pad2(change.getHours()) + ":" + pad2(change.getMinutes());
      if (diffDays === 1) detail += " (domani)";
      else if (diffDays > 1) detail += " (" + DAY_SHORT[change.getDay()] + ")";
    }
    return { state: open ? "open" : "closed", label: open ? "Aperto ora" : "Chiuso ora", detail: detail };
  }

  function getOpenInfo(hoursRaw) {
    if (!hoursRaw) return OPEN_UNKNOWN;
    var minute = Math.floor(Date.now() / 60000);
    var key = minute + "|" + hoursRaw;
    if (statusCache[key]) return statusCache[key];
    var oldKeys = Object.keys(statusCache);
    if (oldKeys.length > 600) {
      oldKeys.forEach(function (k) { if (k.indexOf(minute + "|") !== 0) delete statusCache[k]; });
    }
    var info = computeOpenInfo(hoursRaw);
    statusCache[key] = info;
    return info;
  }

  function prettyHours(raw) {
    return String(raw)
      .replace(/\bMo\b/g, "Lun").replace(/\bTu\b/g, "Mar").replace(/\bWe\b/g, "Mer")
      .replace(/\bTh\b/g, "Gio").replace(/\bFr\b/g, "Ven").replace(/\bSa\b/g, "Sab").replace(/\bSu\b/g, "Dom");
  }

  /* ---------- Caricamento dati ---------- */

  function startLoading() { loadingCount++; var el = $("mapLoading"); if (el) el.hidden = false; }
  function stopLoading() { loadingCount = Math.max(0, loadingCount - 1); var el = $("mapLoading"); if (el && loadingCount === 0) el.hidden = true; }

  var OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
  ];

  function fetchOverpass(query, cb) {
    var endpoints = OVERPASS_ENDPOINTS.slice();
    var finished = false;
    var currentController = null;
    var overallTimer = setTimeout(function () {
      if (finished) return;
      finished = true;
      if (currentController) { try { currentController.abort(); } catch (e) {} }
      cb(new Error("timeout"), null);
    }, 30000);
    function finish(err, els) {
      if (finished) return;
      finished = true;
      clearTimeout(overallTimer);
      cb(err, els);
    }
    function tryNext(i) {
      if (finished) return;
      if (i >= endpoints.length) { finish(new Error("all endpoints failed"), null); return; }
      var controller = null;
      try { controller = new AbortController(); } catch (e) {}
      currentController = controller;
      var timer = setTimeout(function () { if (controller) { try { controller.abort(); } catch (e) {} } }, 15000);
      fetch(endpoints[i], {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
        body: "data=" + encodeURIComponent(query),
        signal: controller ? controller.signal : undefined
      }).then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.text(); }).then(function (txt) {
        clearTimeout(timer);
        if (finished) return;
        var data = JSON.parse(txt);
        var els = (data && data.elements) ? data.elements : [];
        els = els.map(function (el) {
          if (el && typeof el.lat !== "number" && el.center) { el.lat = el.center.lat; el.lon = el.center.lon; }
          return el;
        }).filter(function (e) { return e && typeof e.lat === "number" && typeof e.lon === "number"; });
        finish(null, els);
      }).catch(function () {
        clearTimeout(timer);
        if (finished) return;
        tryNext(i + 1);
      });
    }
    tryNext(0);
  }

  function fromCinemaRecord(r) {
    var lat = Number(r.lat != null ? r.lat : r.a);
    var lon = Number(r.lng != null ? r.lng : r.o);
    var website = cleanWebsite(r.website || r.w || "");
    var tickets = cleanWebsite(r.ticketsUrl || r.website || r.w || "");
    return {
      id: String(r.id || ("c-" + lat + "-" + lon)),
      type: "cinema",
      name: r.name || r.n || "Cinema",
      lat: lat,
      lon: lon,
      addr: r.address || r.ad || "",
      city: r.city || r.c || "",
      region: r.region || "",
      website: website,
      ticketsUrl: tickets || website,
      hours: r.opening_hours || r.hours || r.h || "",
      verified: !!r.verified
    };
  }

  function fromOsmFood(el) {
    var t = el.tags || {};
    var street = [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" ");
    return {
      id: "f" + (el.type || "n") + el.id,
      type: "restaurant",
      name: t.name || "Ristorante",
      lat: el.lat,
      lon: el.lon,
      addr: street,
      city: t["addr:city"] || "",
      region: "",
      website: cleanWebsite(t.website || t["contact:website"] || t.url || ""),
      ticketsUrl: "",
      hours: t.opening_hours || ""
    };
  }

  function syncCinemas() {
    if (!window.CinemasData || typeof window.CinemasData.getAll !== "function") return;
    var all = window.CinemasData.getAll() || [];
    var list = [];
    for (var i = 0; i < all.length; i++) {
      var v = fromCinemaRecord(all[i]);
      if (v.name && isFinite(v.lat) && isFinite(v.lon)) list.push(v);
    }
    cinemas = list;
    rebuildSearchIndex();
    updateMarkers();
  }

  function rebuildSearchIndex() {
    cinemaIndex = [];
    var cityMap = {};
    for (var i = 0; i < cinemas.length; i++) {
      var v = cinemas[i];
      var n = norm(v.name), c = norm(v.city), r = norm(v.region);
      cinemaIndex.push({
        v: v,
        name: n,
        city: c,
        region: r,
        nameWords: n.split(/[^a-z0-9]+/).filter(Boolean),
        cityWords: c.split(/[^a-z0-9]+/).filter(Boolean),
        regionWords: r.split(/[^a-z0-9]+/).filter(Boolean)
      });
      if (c) {
        if (!cityMap[c]) cityMap[c] = { norm: c, name: v.city, region: v.region || "", count: 0, cinemas: [], latSum: 0, lonSum: 0 };
        var g = cityMap[c];
        g.count++;
        g.cinemas.push(v);
        g.latSum += v.lat;
        g.lonSum += v.lon;
        if (!g.region && v.region) g.region = v.region;
      }
    }
    cityIndex = Object.keys(cityMap).map(function (k) {
      var g = cityMap[k];
      return {
        norm: g.norm,
        name: g.name,
        region: g.region,
        count: g.count,
        cinemas: g.cinemas,
        lat: g.latSum / g.count,
        lon: g.lonSum / g.count,
        words: g.norm.split(/[^a-z0-9]+/).filter(Boolean)
      };
    });
    cityIndex.sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, "it"); });
  }

  function loadCinemas() {
    if (cinemasLoaded || cinemasLoading) return;
    if (!window.CinemasData || typeof window.CinemasData.loadInitial !== "function") {
      cinemasError = true;
      updateStatus();
      return;
    }
    cinemasLoading = true;
    cinemasError = false;
    startLoading();
    updateStatus();
    window.CinemasData.loadInitial().then(function () {
      cinemasLoading = false;
      stopLoading();
      cinemasLoaded = true;
      syncCinemas();
      if (pendingExpand) {
        var p = pendingExpand;
        pendingExpand = null;
        expandRegion(p.lat, p.lon);
      }
    }).catch(function () {
      cinemasLoading = false;
      stopLoading();
      cinemasError = true;
      updateStatus();
      toast("Cinema non caricati. Riprova.");
    });
  }

  function originForFood() {
    if (searchLoc) return { lat: searchLoc.lat, lon: searchLoc.lon };
    if (userLoc) return { lat: userLoc.lat, lon: userLoc.lon };
    if (map) { var c = map.getCenter(); return { lat: c.lat, lon: c.lng }; }
    return null;
  }

  function queryFood(force) {
    if (!map) return;
    var o = originForFood();
    if (!o) return;
    var key = o.lat.toFixed(3) + "," + o.lon.toFixed(3) + "," + radius;
    if (!force && key === foodKey && (foodVenues.length || foodLoading)) return;
    foodRequestId++;
    var rid = foodRequestId;
    foodKey = key;
    foodLoading = true;
    foodError = false;
    startLoading();
    var q = '[out:json][timeout:15];(' +
      'node["amenity"~"^(restaurant|fast_food)$"](around:' + radius + ',' + o.lat + ',' + o.lon + ');' +
      'way["amenity"~"^(restaurant|fast_food)$"](around:' + radius + ',' + o.lat + ',' + o.lon + ');' +
      'relation["amenity"~"^(restaurant|fast_food)$"](around:' + radius + ',' + o.lat + ',' + o.lon + ');' +
      ');out center;';
    fetchOverpass(q, function (err, els) {
      if (rid !== foodRequestId) return;
      foodLoading = false;
      stopLoading();
      if (err) {
        foodError = true;
        updateMarkers();
        if (catFilter === "restaurant") toast("Ristoranti non caricati. Riprova.");
        return;
      }
      foodError = false;
      foodVenues = (els || []).map(fromOsmFood);
      Object.keys(markerCache).forEach(function (id) {
        if (id.charAt(0) === "f") {
          var m = markerCache[id];
          if (m && m._onMap) { try { map.removeLayer(m); } catch (e) {} }
          delete markerCache[id];
        }
      });
      updateMarkers();
    });
  }

  /* ---------- Marker ---------- */

  function iconFor(type) {
    if (type === "cinema") {
      if (!cinemaIcon) cinemaIcon = L.divIcon({ html: '<div class="vpin cinema">🎬</div>', className: "vpin-wrap", iconSize: [38, 46], iconAnchor: [19, 45] });
      return cinemaIcon;
    }
    if (!foodIcon) foodIcon = L.divIcon({ html: '<div class="vpin food">🍕</div>', className: "vpin-wrap", iconSize: [38, 46], iconAnchor: [19, 45] });
    return foodIcon;
  }

  function filteredVenues() {
    return catFilter === "cinema" ? cinemas : foodVenues;
  }

  function removeDomMarker(id) {
    var m = markerCache[id];
    if (!m) return;
    if (m._onMap) { try { map.removeLayer(m); } catch (e) {} m._onMap = false; }
    delete markerCache[id];
  }

  function clearDomMarkers() {
    Object.keys(markerCache).forEach(removeDomMarker);
  }

  function removeDotMarker(id) {
    var m = dotCache[id];
    if (!m) return;
    if (m._onMap) { try { map.removeLayer(m); } catch (e) {} m._onMap = false; }
    delete dotCache[id];
  }

  function clearDotMarkers() {
    Object.keys(dotCache).forEach(removeDotMarker);
  }

  function setPinSelected(id) {
    Object.keys(markerCache).forEach(function (key) {
      var m = markerCache[key];
      var el = m && m.getElement && m.getElement();
      if (!el) return;
      var pin = el.querySelector(".vpin");
      if (pin) pin.classList.toggle("sel", key === id);
    });
    Object.keys(dotCache).forEach(function (key) {
      var m = dotCache[key];
      if (!m || !m.setStyle) return;
      var sel = key === id;
      m.setStyle({
        radius: sel ? 7 : 4.5,
        weight: sel ? 2.5 : 1.5,
        fillColor: sel ? "#ec4899" : (m._fill || "#7c3aed")
      });
    });
  }

  function cinemaOrigin() {
    if (userLoc) return { lat: userLoc.lat, lon: userLoc.lon };
    if (searchLoc) return { lat: searchLoc.lat, lon: searchLoc.lon };
    return null;
  }

  function countCinemasWithin(origin, maxDist) {
    var n = 0;
    for (var i = 0; i < cinemas.length; i++) {
      var c = cinemas[i];
      if (haversine(origin, { lat: c.lat, lon: c.lon }) <= maxDist) n++;
    }
    return n;
  }

  function updateMarkers() {
    if (!map || !window.L) return;
    var list = filteredVenues();
    var bounds = map.getBounds().pad(0.2);
    var center = map.getCenter();
    var centerPt = { lat: center.lat, lon: center.lng };
    var origin = catFilter === "cinema" ? cinemaOrigin() : originForFood();
    var useOrigin = !!origin && bounds.contains([origin.lat, origin.lon]);
    var refPoint = useOrigin ? origin : centerPt;
    var effRadius = cinemaRadius;
    cinemaRadiusApplied = false;
    if (catFilter === "cinema" && useOrigin) {
      if (!countCinemasWithin(origin, effRadius) && effRadius < 80000) effRadius = 80000;
      activeCinemaRadius = effRadius;
      activeCinemaTotal = countCinemasWithin(origin, effRadius);
      cinemaRadiusApplied = true;
    }
    var vis = [];
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (!bounds.contains([v.lat, v.lon])) continue;
      var dist = haversine(refPoint, { lat: v.lat, lon: v.lon });
      if (catFilter === "cinema" && useOrigin && dist > effRadius) continue;
      vis.push({ v: v, dist: dist });
    }
    vis.sort(function (a, b) { return a.dist - b.dist; });
    visibleTotal = vis.length;
    var max = catFilter === "cinema"
      ? (map.getZoom() <= 8 ? MAX_CINEMA_DOTS : MAX_CINEMA_PINS)
      : MAX_FOOD_MARKERS;
    if (vis.length > max) vis = vis.slice(0, max);
    if (selectedVenue && selectedVenue.id) {
      var hasSel = false;
      for (var k = 0; k < vis.length; k++) if (vis[k].v.id === selectedVenue.id) { hasSel = true; break; }
      if (!hasSel) {
        for (var j = 0; j < list.length; j++) {
          if (list[j].id !== selectedVenue.id) continue;
          var sv = list[j];
          if (!bounds.contains([sv.lat, sv.lon])) break;
          var sd = haversine(refPoint, { lat: sv.lat, lon: sv.lon });
          if (!(catFilter === "cinema" && useOrigin && sd > effRadius)) {
            vis.push({ v: sv, dist: sd });
            vis.sort(function (a, b) { return a.dist - b.dist; });
          }
          break;
        }
      }
    }
    var venues = vis.map(function (x) { return x.v; });
    var useDots = map.getZoom() <= 8 && typeof L.circleMarker === "function";
    if (useDots) {
      clearDomMarkers();
      var wantedDots = {};
      venues.forEach(function (v) { wantedDots[v.id] = true; });
      Object.keys(dotCache).forEach(function (id) { if (!wantedDots[id]) removeDotMarker(id); });
      venues.forEach(function (v) {
        var m = dotCache[v.id];
        if (!m) {
          var fill = v.type === "cinema" ? "#7c3aed" : "#0ea5e9";
          m = L.circleMarker([v.lat, v.lon], {
            radius: 4.5, color: "#ffffff", weight: 1.5,
            fillColor: fill, fillOpacity: 0.95,
            renderer: canvasRenderer || undefined,
            bubblingMouseEvents: false
          });
          m._fill = fill;
          m.on("click", function (e) {
            if (e && e.originalEvent && L.DomEvent && L.DomEvent.stopPropagation) L.DomEvent.stopPropagation(e.originalEvent);
            showVenueSheet(v);
          });
          dotCache[v.id] = m;
        }
        if (!m._onMap) { m.addTo(map); m._onMap = true; }
        var sel = v.id === selectedVenueId;
        m.setStyle({
          radius: sel ? 7 : 4.5,
          weight: sel ? 2.5 : 1.5,
          fillColor: sel ? "#ec4899" : m._fill
        });
      });
    } else {
      clearDotMarkers();
      var wanted = {};
      venues.forEach(function (v) { wanted[v.id] = true; });
      Object.keys(markerCache).forEach(function (id) { if (!wanted[id]) removeDomMarker(id); });
      venues.forEach(function (v) {
        var m = markerCache[v.id];
        if (!m) {
          m = L.marker([v.lat, v.lon], { icon: iconFor(v.type), title: v.name, keyboard: false, bubblingMouseEvents: false });
          m.on("click", function (e) {
            if (e && e.originalEvent && L.DomEvent && L.DomEvent.stopPropagation) L.DomEvent.stopPropagation(e.originalEvent);
            showVenueSheet(v);
          });
          markerCache[v.id] = m;
        }
        if (!m._onMap) { m.addTo(map); m._onMap = true; }
        var el = m.getElement && m.getElement();
        if (el) {
          var pin = el.querySelector(".vpin");
          if (pin) pin.classList.toggle("sel", v.id === selectedVenueId);
        }
      });
    }
    visibleVenues = venues;
    updateStatus();
  }

  function updateZoomClass() {
    var wrap = $("mapWrap");
    if (wrap && map) wrap.classList.toggle("zoom-far", map.getZoom() <= 8);
  }

  function bindRetry() {
    var rb = $("mapRetryBtn");
    if (!rb) return;
    rb.addEventListener("click", function () {
      if (cinemasError) loadCinemas();
      if (foodError) queryFood(true);
      if (!cinemasError && !foodError) updateMarkers();
    });
  }

  function updateStatus() {
    var st = $("mapStatus");
    if (!st) return;
    if (cinemasError && !cinemasLoaded) {
      st.innerHTML = '⚠️ Cinema non caricati. <button type="button" class="btn map-mini" id="mapRetryBtn">Riprova</button>';
      bindRetry();
      return;
    }
    if (!cinemasLoaded && cinemasLoading) {
      st.textContent = "Carico i cinema d'Italia…";
      return;
    }
    var html;
    if (catFilter === "cinema") {
      var visCine = visibleVenues.length;
      if (cinemaRadiusApplied) {
        html = "🎬 " + fmtInt(visCine) + (activeCinemaTotal > visCine ? " di " + fmtInt(activeCinemaTotal) : "") + " cinema entro " + (activeCinemaRadius / 1000) + " km";
        if (activeCinemaRadius > cinemaRadius) html += " · raggio allargato";
      } else if (visibleTotal > visCine) {
        html = "🎬 " + fmtInt(visCine) + " di " + fmtInt(visibleTotal) + " cinema in vista";
      } else {
        html = "🎬 " + fmtInt(visCine) + " cinema in vista · " + fmtInt(cinemas.length) + " in Italia";
      }
    } else {
      html = "🍕 " + fmtInt(foodVenues.length) + " ristoranti e fast food · " + (radius / 1000) + " km" + (foodLoading ? " · carico…" : "");
    }
    if (locating) html += " · 📍 Cerco posizione…";
    else if (userLoc) html += " · 📍 Posizione attiva" + (userAccuracy ? " (±" + Math.round(userAccuracy) + " m)" : "");
    else if (geoFailed) html += " · 📍 Posizione non disponibile";
    else if (!searchLoc) html += " · 📍 🎯";
    var retryBtn = (foodError && catFilter === "restaurant") ? ' <button type="button" class="btn map-mini" id="mapRetryBtn">Riprova</button>' : "";
    st.innerHTML = esc(html) + retryBtn;
    bindRetry();
  }

  /* ---------- Percorso in auto + strada sulla mappa ---------- */

  function clearRoute() {
    routeSeq++;
    routeActive = false;
    if (map && routeLayers.length) {
      routeLayers.forEach(function (l) { try { map.removeLayer(l); } catch (e) {} });
    }
    routeLayers = [];
    setRouteBadge("");
  }

  function drawRoute(points, fallback) {
    if (!map || !window.L || !points || points.length < 2) return;
    if (fallback) {
      routeLayers.push(L.polyline(points, {
        color: "#1d4ed8", weight: 9, opacity: 0.35,
        lineCap: "round", lineJoin: "round", interactive: false
      }).addTo(map));
      routeLayers.push(L.polyline(points, {
        color: "#3b82f6", weight: 5, opacity: 0.95, dashArray: "2 10",
        lineCap: "round", lineJoin: "round", interactive: false
      }).addTo(map));
    } else {
      routeLayers.push(L.polyline(points, {
        color: "#1d4ed8", weight: 10, opacity: 0.35,
        lineCap: "round", lineJoin: "round", interactive: false
      }).addTo(map));
      routeLayers.push(L.polyline(points, {
        color: "#2563eb", weight: 5.5, opacity: 1,
        lineCap: "round", lineJoin: "round", interactive: false
      }).addTo(map));
    }
    routeActive = true;
  }

  function paintRoute(main, sub) {
    var el = $("sheetRoute");
    if (!el) return;
    el.innerHTML = '<span class="vs-route-ico">🚗</span><div><span class="vs-route-main">' + esc(main) + '</span><span class="sub">' + esc(sub) + '</span></div>';
  }

  function setRouteBadge(text) {
    var badge = $("mapRouteBadge");
    var txt = $("mapRouteText");
    if (!badge || !txt) return;
    if (!text) { badge.hidden = true; txt.textContent = ""; return; }
    txt.textContent = text;
    badge.hidden = false;
  }

  function paintRouteIdle(v) {
    if (!userLoc) {
      paintRoute("Posizione non attiva", "Tocca 🎯 o Portami qui");
      return;
    }
    paintRoute("Percorso in auto", "Tocca Portami qui per calcolarlo");
  }

  function paintRouteResult(res, fromFallback) {
    var dist = fmtKm(res.km * 1000);
    var time = fmtDuration(res.minutes);
    var sub = res.est ? "in auto · stima (strada non disponibile)" : (fromFallback ? "in auto · dalla tua zona" : "in auto dal tuo punto");
    paintRoute(time + " · " + dist, sub);
    setRouteBadge(dist + " · " + time + (res.est ? " · stima" : ""));
  }

  function fitRouteBounds(origin, v) {
    if (!map || !window.L) return;
    var b = L.latLngBounds([[origin.lat, origin.lon], [v.lat, v.lon]]);
    map.fitBounds(b, { paddingTopLeft: [40, 150], paddingBottomRight: [40, 240], maxZoom: 15, animate: true });
  }

  function startRoute(v, fallbackOrigin) {
    if (!v || !map) return;
    var run = function (origin, fromFallback) {
      if (!origin) return;
      if (Math.abs(origin.lat - v.lat) < 0.00002 && Math.abs(origin.lon - v.lon) < 0.00002) {
        paintRoute("Sei già qui 🎉", "");
        setRouteBadge("");
        return;
      }
      clearRoute();
      var seq = routeSeq;
      var key = origin.lat.toFixed(4) + "," + origin.lon.toFixed(4) + ";" + v.lat.toFixed(4) + "," + v.lon.toFixed(4);
      var cached = routeCache.get(key);
      if (cached) {
        drawRoute(cached.points, false);
        paintRouteResult(cached, fromFallback);
        fitRouteBounds(origin, v);
        return;
      }
      paintRoute("Calcolo il percorso…", fromFallback ? "in auto · dalla tua zona" : "in auto dal tuo punto");
      setRouteBadge("Calcolo…");
      var url = "https://router.project-osrm.org/route/v1/driving/" +
        origin.lon + "," + origin.lat + ";" + v.lon + "," + v.lat + "?overview=full&geometries=geojson&alternatives=false&steps=false";
      fetchWithTimeout(url, 6000, { headers: { "Accept": "application/json" } }).then(function (r) {
        if (!r.ok) throw new Error("http " + r.status);
        return r.json();
      }).then(function (d) {
        if (!d || d.code !== "Ok" || !d.routes || !d.routes[0] || typeof d.routes[0].duration !== "number") throw new Error("no route");
        var route = d.routes[0];
        var pts = [];
        if (route.geometry && Array.isArray(route.geometry.coordinates)) {
          route.geometry.coordinates.forEach(function (c) {
            if (c && c.length >= 2) pts.push([c[1], c[0]]);
          });
        }
        if (pts.length < 2) pts = [[origin.lat, origin.lon], [v.lat, v.lon]];
        var res = { minutes: Math.max(1, Math.round(route.duration / 60)), km: route.distance / 1000, points: pts, est: false };
        routeCache.set(key, res);
        if (seq !== routeSeq || !selectedVenue || selectedVenue.id !== v.id) return;
        drawRoute(res.points, false);
        paintRouteResult(res, fromFallback);
        fitRouteBounds(origin, v);
      }).catch(function () {
        var d = haversine(origin, v);
        var res = {
          minutes: Math.max(1, Math.round((d * 1.3) / (35000 / 60))),
          km: (d * 1.3) / 1000,
          points: [[origin.lat, origin.lon], [v.lat, v.lon]],
          est: true
        };
        if (seq !== routeSeq || !selectedVenue || selectedVenue.id !== v.id) return;
        drawRoute(res.points, true);
        paintRouteResult(res, fromFallback);
        fitRouteBounds(origin, v);
      });
    };
    var hasFallback = !!(fallbackOrigin && isFinite(fallbackOrigin.lat) && isFinite(fallbackOrigin.lon));
    requestUserLocation(function (ok) {
      if (ok) {
        run({ lat: userLoc.lat, lon: userLoc.lon }, false);
        return;
      }
      if (hasFallback) run({ lat: Number(fallbackOrigin.lat), lon: Number(fallbackOrigin.lon) }, true);
    }, { center: false, silent: hasFallback });
  }

  function siteSearchUrl(v) {
    var label = v.type === "cinema" ? "cinema sito ufficiale biglietti" : "ristorante sito ufficiale";
    return "https://www.google.com/search?q=" + encodeURIComponent('"' + v.name + '" ' + (v.city || "") + " " + label);
  }

  /* ---------- Scheda luogo ---------- */

  function closeSheet() {
    var sheet = $("mapSheet");
    if (sheet) sheet.hidden = true;
    selectedVenue = null;
    selectedVenueId = null;
    setPinSelected(null);
  }

  function showVenueSheet(venue, opts) {
    opts = opts || {};
    clearRoute();
    selectedVenue = venue;
    selectedVenueId = venue.id;
    setPinSelected(venue.id);
    var sheet = $("mapSheet");
    var content = $("mapSheetContent");
    var title = $("mapSheetTitle");
    if (!sheet || !content) return;
    var info = getOpenInfo(venue.hours);
    var isCinema = venue.type === "cinema";
    var place = [venue.addr, venue.city].filter(Boolean).join(", ");
    if (venue.region) place = place ? place + " · " + venue.region : venue.region;
    var distLine = "";
    if (userLoc && isFinite(venue.lat) && isFinite(venue.lon)) {
      distLine = '<div class="vs-addr">📏 ' + esc(fmtKm(haversine(userLoc, { lat: venue.lat, lon: venue.lon }))) + ' da te</div>';
    }
    var badge = isCinema
      ? '<span class="vs-badge cinema">🎬 Cinema</span>'
      : '<span class="vs-badge food">🍕 Ristorante</span>';
    var stateCls = info.state === "open" ? "open" : info.state === "closed" ? "closed" : "unknown";
    var stateTxt = info.label + (info.detail ? " · " + info.detail : "");
    var hoursBlock = venue.hours
      ? '<div class="vs-hours"><div class="vs-k">🕒 Orari</div><div>' + esc(prettyHours(venue.hours)) + '</div></div>'
      : '<div class="vs-hours"><div class="vs-k">🕒 Orari</div><div class="mut">Non registrati · controlla il sito</div></div>';
    var site = isCinema ? (venue.ticketsUrl || venue.website) : venue.website;
    var siteBtn = site
      ? '<a class="btn pri vs-site" href="' + esc(site) + '" target="_blank" rel="noopener noreferrer">' + (isCinema ? "🎟️ Sito / Biglietti" : "🌐 Sito ufficiale") + '</a>'
      : '<a class="btn pri vs-site" href="' + esc(siteSearchUrl(venue)) + '" target="_blank" rel="noopener noreferrer">' + (isCinema ? "🔎 Cerca sito e biglietti" : "🔎 Cerca sito") + '</a>';
    var dirBtn = '<button type="button" class="btn vs-nav" id="sheetRouteBtn">🚗 Portami qui</button>';

    if (title) title.textContent = venue.name;
    content.innerHTML =
      '<div class="vs-top">' + badge + '<span class="vs-state ' + stateCls + '">● ' + esc(stateTxt) + '</span></div>' +
      (place ? '<div class="vs-addr">📍 ' + esc(place) + '</div>' : '') +
      distLine +
      hoursBlock +
      '<div class="vs-route" id="sheetRoute"></div>' +
      '<div class="vs-actions">' + siteBtn + dirBtn + '</div>';

    sheet.hidden = false;
    attachSwipe(sheet);
    var routeBtn = $("sheetRouteBtn");
    if (routeBtn) routeBtn.addEventListener("click", function () { startRoute(venue); });
    paintRouteIdle(venue);
    if (!opts.noPan && map && map.panInside) {
      try {
        var sheetH = Math.min(window.innerHeight * 0.5, 400);
        map.panInside([venue.lat, venue.lon], { paddingTopLeft: [30, 140], paddingBottomRight: [30, sheetH] });
      } catch (e) {}
    }
  }

  function attachSwipe(sheet) {
    if (sheet.__swipeBound) return;
    sheet.__swipeBound = true;
    var startY = 0, currentY = 0, dragging = false;
    sheet.addEventListener("touchstart", function (e) { startY = (e.touches ? e.touches[0].clientY : e.clientY); currentY = startY; dragging = true; }, { passive: true });
    sheet.addEventListener("touchmove", function (e) {
      if (!dragging) return;
      currentY = (e.touches ? e.touches[0].clientY : e.clientY);
      var dy = currentY - startY;
      if (dy > 0) sheet.style.transform = "translateY(" + dy + "px)";
    }, { passive: true });
    sheet.addEventListener("touchend", function () {
      if (!dragging) return;
      dragging = false;
      var dy = currentY - startY;
      sheet.style.transform = "";
      if (dy > 80) closeSheet();
    });
  }

  /* ---------- Posizione utente (pallino Google Maps) ---------- */

  function setUserMarker(lat, lon, accuracy) {
    if (!map) return;
    if (userMarker) { try { map.removeLayer(userMarker); } catch (e) {} userMarker = null; }
    if (userCircle) { try { map.removeLayer(userCircle); } catch (e) {} userCircle = null; }
    if (accuracy && accuracy > 60) {
      userCircle = L.circle([lat, lon], {
        radius: Math.min(accuracy, 2000), color: "#1a73e8", weight: 1, opacity: 0.35,
        fillColor: "#1a73e8", fillOpacity: 0.10, interactive: false
      }).addTo(map);
    }
    userMarker = L.marker([lat, lon], {
      icon: L.divIcon({ className: "user-dot-wrap", html: '<div class="user-dot"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
      interactive: false, keyboard: false, zIndexOffset: 1000
    }).addTo(map);
  }

  function expandRegion(lat, lon) {
    if (!lat || !lon) return;
    if (!cinemasLoaded) { pendingExpand = { lat: lat, lon: lon }; return; }
    if (window.CinemasData && typeof window.CinemasData.expandAround === "function") {
      try { window.CinemasData.expandAround(lat, lon); } catch (e) {}
    }
  }

  function requestUserLocation(cb, opts) {
    opts = opts || {};
    if (userLoc) { if (cb) cb(true); return; }
    if (cb) locatingCbs.push(cb);
    if (locating) return;
    if (!navigator.geolocation) {
      geoFailed = true;
      var cbs = locatingCbs; locatingCbs = [];
      cbs.forEach(function (fn) { try { fn(false); } catch (e) {} });
      if (!opts.silent) toast("GPS non disponibile: cerca un cinema o sposta la mappa.");
      updateStatus();
      return;
    }
    locating = true;
    startLoading();
    navigator.geolocation.getCurrentPosition(function (pos) {
      locating = false;
      stopLoading();
      userLoc = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      userAccuracy = pos.coords.accuracy;
      geoFailed = false;
      searchLoc = null;
      foodKey = "";
      setUserMarker(userLoc.lat, userLoc.lon, pos.coords.accuracy);
      if (map) {
        if (opts.center !== false) map.setView([userLoc.lat, userLoc.lon], 14);
        if (catFilter === "restaurant") queryFood(false);
        updateMarkers();
        var sugInp = $("mapCity");
        var sugBox = $("mapSuggest");
        if (sugInp && sugBox && !sugBox.hidden && (sugInp.value || "").trim()) renderSuggestions(sugInp.value);
      }
      expandRegion(userLoc.lat, userLoc.lon);
      var cbs = locatingCbs; locatingCbs = [];
      cbs.forEach(function (fn) { try { fn(true); } catch (e) {} });
      if (routeActive && selectedVenue) startRoute(selectedVenue);
      else if (selectedVenue && $("mapSheet") && !$("mapSheet").hidden) paintRouteIdle(selectedVenue);
    }, function () {
      locating = false;
      geoFailed = true;
      stopLoading();
      var cbs = locatingCbs; locatingCbs = [];
      cbs.forEach(function (fn) { try { fn(false); } catch (e) {} });
      if (!opts.silent) toast("GPS non disponibile: cerca un cinema o sposta la mappa.");
      updateStatus();
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  }

  function centerOnUser(manual) {
    requestUserLocation(function (ok) {
      if (ok && manual) toast("Posizione trovata");
    }, { center: true, silent: !manual });
  }

  /* ---------- Ricerca ---------- */

  function editDistance(a, b, max) {
    var la = a.length, lb = b.length;
    if (!la) return lb;
    if (!lb) return la;
    if (max != null && Math.abs(la - lb) > max) return max + 1;
    var d = [];
    var i, j;
    for (i = 0; i <= la; i++) d[i] = [i];
    for (j = 0; j <= lb; j++) d[0][j] = j;
    for (i = 1; i <= la; i++) {
      for (j = 1; j <= lb; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        var val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a.charAt(i - 1) === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1)) {
          val = Math.min(val, d[i - 2][j - 2] + 1);
        }
        d[i][j] = val;
      }
    }
    return d[la][lb];
  }

  function tokenFieldScore(token, field, words) {
    if (!field) return 0;
    var idx = field.indexOf(token);
    if (idx === 0) return 100;
    if (idx > 0) {
      for (var i = 0; i < words.length; i++) if (words[i].indexOf(token) === 0) return 85;
      return token.length <= 2 ? 0 : 70;
    }
    if (token.length < 3) return 0;
    var max = token.length >= 6 ? 2 : 1;
    var best = 0;
    for (i = 0; i < words.length; i++) {
      var w = words[i];
      if (Math.abs(w.length - token.length) > max) continue;
      var d = editDistance(token, w, max);
      if (d <= max) {
        var s = d === 1 ? (token.length >= 6 ? 60 : 55) : 40;
        if (s > best) best = s;
      }
    }
    return best;
  }

  function searchCinemasScored(q) {
    var nq = norm(q).trim();
    if (!nq) return [];
    var tokens = nq.split(/\s+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < cinemaIndex.length; i++) {
      var c = cinemaIndex[i];
      var total = 0;
      var ok = true;
      var sawDirect = false;
      for (var j = 0; j < tokens.length; j++) {
        var t = tokens[j];
        var s1 = tokenFieldScore(t, c.name, c.nameWords);
        var s2 = tokenFieldScore(t, c.city, c.cityWords);
        var s3 = tokenFieldScore(t, c.region, c.regionWords);
        if (s1 >= 70 || s2 >= 70 || s3 >= 70) sawDirect = true;
        var best = Math.max(s1 * 1.15, s2, s3 * 0.8);
        if (best <= 0) { ok = false; break; }
        total += best;
      }
      if (!ok) continue;
      if (c.name === nq) total += 120;
      else if (c.name.indexOf(nq) === 0) total += 80;
      if (c.city === nq) total += 105;
      else if (c.city.indexOf(nq) === 0) total += 90;
      if (c.region === nq) total += 70;
      else if (c.region.indexOf(nq) === 0) total += 55;
      if (nq.length <= 2 && c.city.indexOf(nq) === 0) total += 30;
      var dist = userLoc ? haversine(userLoc, { lat: c.v.lat, lon: c.v.lon }) : null;
      out.push({ v: c.v, score: total, direct: sawDirect, dist: dist });
    }
    var anyDirect = out.some(function (x) { return x.direct; });
    if (anyDirect) out = out.filter(function (x) { return x.direct; });
    if (userLoc) {
      var within = out.filter(function (x) { return x.dist <= cinemaRadius; });
      if (!within.length && cinemaRadius < 80000) within = out.filter(function (x) { return x.dist <= 80000; });
      if (within.length) out = within;
      out.sort(function (a, b) { return a.dist - b.dist || b.score - a.score || a.v.name.localeCompare(b.v.name, "it"); });
    } else {
      out.sort(function (a, b) { return b.score - a.score || a.v.name.localeCompare(b.v.name, "it"); });
    }
    return out;
  }

  function searchCinemas(q) {
    return searchCinemasScored(q).map(function (x) { return x.v; });
  }

  function citySuggestions(q, limit) {
    var nq = norm(q).trim();
    if (!nq) return [];
    var tokens = nq.split(/\s+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < cityIndex.length; i++) {
      var g = cityIndex[i];
      var total = 0;
      var ok = true;
      var sawDirect = false;
      for (var j = 0; j < tokens.length; j++) {
        var s = tokenFieldScore(tokens[j], g.norm, g.words);
        if (s >= 70) sawDirect = true;
        if (s <= 0) { ok = false; break; }
        total += s;
      }
      if (!ok) continue;
      if (g.norm === nq) total += 200;
      else if (g.norm.indexOf(nq) === 0) total += 140;
      if (nq.length <= 2 && g.norm.indexOf(nq) === 0) total += 50;
      out.push({ g: g, score: total, direct: sawDirect });
    }
    var anyDirect = out.some(function (x) { return x.direct; });
    if (anyDirect) out = out.filter(function (x) { return x.direct; });
    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.g.count !== a.g.count) return b.g.count - a.g.count;
      return a.g.name.localeCompare(b.g.name, "it");
    });
    return out.slice(0, limit || 6).map(function (x) { return x.g; });
  }

  function nearestCinemas(lat, lon, limit, maxDist) {
    var out = [];
    for (var i = 0; i < cinemas.length; i++) {
      var v = cinemas[i];
      var d = haversine({ lat: lat, lon: lon }, { lat: v.lat, lon: v.lon });
      if (maxDist && d > maxDist) continue;
      out.push({ v: v, dist: d });
    }
    out.sort(function (a, b) { return a.dist - b.dist; });
    return out.slice(0, limit || 8);
  }

  function nearestCinemasSmart(lat, lon, limit) {
    var out = nearestCinemas(lat, lon, limit, cinemaRadius);
    if (!out.length && cinemaRadius < 80000) out = nearestCinemas(lat, lon, limit, 80000);
    if (!out.length) out = nearestCinemas(lat, lon, limit);
    return out;
  }

  function isFoodQuery(q) {
    return /(^|\s)(pizzeria|pizzerie|ristorante|ristoranti|restaurant|fast\s*food|fastfood|burger|hamburger|sushi|pub|trattoria|osteria|paninoteca|kebab|gelateria|birreria|steakhouse|mcdonald|mcdonalds|kfc)(\s|$)/.test(norm(q));
  }

  function geocodeQuery(q, cb) {
    var key = norm(q).trim();
    if (!key) { cb(null); return; }
    if (Object.prototype.hasOwnProperty.call(geocodeCache, key)) { cb(geocodeCache[key]); return; }
    if (isFoodQuery(key)) { cb(null); return; }
    var url = "https://nominatim.openstreetmap.org/search?format=json&limit=3&countrycodes=it&accept-language=it&q=" + encodeURIComponent(q);
    fetchWithTimeout(url, 6500, { headers: { "Accept": "application/json" } }).then(function (r) {
      if (!r.ok) throw new Error("geocode");
      return r.json();
    }).then(function (list) {
      var pick = null;
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          var it = list[i];
          var cls = it.class || it.class_name || "";
          var typ = it.type || "";
          if (cls === "place" || (cls === "boundary" && typ === "administrative") || (cls === "boundary" && typ === "postal_code")) { pick = it; break; }
        }
      }
      if (!pick || !isFinite(Number(pick.lat)) || !isFinite(Number(pick.lon))) {
        geocodeCache[key] = null;
        cb(null);
        return;
      }
      var res = {
        lat: Number(pick.lat),
        lon: Number(pick.lon),
        label: pick.name || String(pick.display_name || q).split(",")[0].trim() || q
      };
      geocodeCache[key] = res;
      cb(res);
    }).catch(function () { cb(null); });
  }

  function hideSuggestions() {
    suggestSeq++;
    if (suggestTimer) { clearTimeout(suggestTimer); suggestTimer = null; }
    var box = $("mapSuggest");
    if (box) { box.hidden = true; box.innerHTML = ""; }
    currentSuggestions = [];
    var inp = $("mapCity");
    if (inp) inp.setAttribute("aria-expanded", "false");
  }

  function suggestionItemHtml(item, idx, nearLabel) {
    if (item.kind === "city") {
      var g = item.group;
      return '<button type="button" class="map-suggest-item city" role="option" data-suggest-index="' + idx + '">' +
        '<span class="ms-name">📍 ' + esc(g.name) + '</span>' +
        '<span class="ms-meta">' + esc([g.region, g.count + " cinema"].filter(Boolean).join(" · ")) + '</span>' +
        '</button>';
    }
    var v = item.venue;
    var dist = item.dist != null ? item.dist : (userLoc ? haversine(userLoc, { lat: v.lat, lon: v.lon }) : null);
    var metaParts = [];
    if (nearLabel) metaParts.push("Vicino a " + nearLabel);
    else {
      if (v.city) metaParts.push(v.city);
      if (v.region) metaParts.push(v.region);
    }
    if (dist != null) metaParts.push(fmtKm(dist) + " da te");
    var meta = metaParts.join(" · ");
    return '<button type="button" class="map-suggest-item" role="option" data-suggest-index="' + idx + '" data-cinema-id="' + esc(v.id) + '">' +
      '<span class="ms-name">' + esc(v.name) + '</span>' +
      (meta ? '<span class="ms-meta">' + esc(meta) + '</span>' : '') +
      '</button>';
  }

  function paintSuggestions(box, items, nearLabel) {
    currentSuggestions = items;
    var html = "";
    if (nearLabel) {
      html += '<div class="map-suggest-group">Cinema più vicini a ' + esc(nearLabel) + '</div>';
      items.forEach(function (item, idx) { html += suggestionItemHtml(item, idx, nearLabel); });
    } else {
      var cityItems = items.filter(function (it) { return it.kind === "city"; });
      var cinemaItems = items.filter(function (it) { return it.kind !== "city"; });
      if (cityItems.length && cinemaItems.length) {
        html += '<div class="map-suggest-group">Città</div>';
        items.forEach(function (item, idx) { if (item.kind === "city") html += suggestionItemHtml(item, idx, null); });
        html += '<div class="map-suggest-group">' + (userLoc ? 'Cinema più vicini' : 'Cinema') + '</div>';
        items.forEach(function (item, idx) { if (item.kind !== "city") html += suggestionItemHtml(item, idx, null); });
      } else {
        items.forEach(function (item, idx) { html += suggestionItemHtml(item, idx, null); });
      }
    }
    box.innerHTML = html;
    box.hidden = false;
    var inp = $("mapCity");
    if (inp) inp.setAttribute("aria-expanded", "true");
  }

  function renderSuggestions(q) {
    var box = $("mapSuggest");
    if (!box) return;
    q = (q || "").trim();
    if (!q) { hideSuggestions(); return; }
    if (!cinemasLoaded) {
      box.innerHTML = '<div class="map-suggest-empty">' + (cinemasError ? 'Cinema non disponibili' : 'Carico i cinema…') + '</div>';
      box.hidden = false;
      currentSuggestions = [];
      var inpLoad = $("mapCity");
      if (inpLoad) inpLoad.setAttribute("aria-expanded", "true");
      return;
    }
    var nq = norm(q).trim();
    var cityLimit = nq.length <= 2 ? 6 : 4;
    var cinemaLimit = nq.length <= 2 ? 4 : 8;
    var cities = citySuggestions(q, cityLimit);
    var scored = searchCinemasScored(q);
    var cityItems = cities.map(function (g) { return { kind: "city", group: g }; });
    var cinemaItems = scored.slice(0, cinemaLimit).map(function (x) { return { kind: "cinema", venue: x.v, dist: x.dist }; });
    if (suggestTimer) { clearTimeout(suggestTimer); suggestTimer = null; }
    var seq = ++suggestSeq;
    if (cityItems.length || cinemaItems.length) {
      paintSuggestions(box, cityItems.concat(cinemaItems), null);
      return;
    }
    if (nq.length >= 3 && !isFoodQuery(nq)) {
      box.innerHTML = '<div class="map-suggest-empty">Cerco cinema vicino a “' + esc(q) + '”…</div>';
      box.hidden = false;
      currentSuggestions = [];
      var inp0 = $("mapCity");
      if (inp0) inp0.setAttribute("aria-expanded", "true");
      suggestTimer = setTimeout(function () {
        suggestTimer = null;
        geocodeQuery(q, function (res) {
          if (seq !== suggestSeq) return;
          var inp = $("mapCity");
          if (!inp || norm(inp.value || "").trim() !== nq) return;
          if (!res) {
            box.innerHTML = '<div class="map-suggest-empty">Nessun cinema trovato per “' + esc(q) + '”.</div>';
            currentSuggestions = [];
            box.hidden = false;
            inp.setAttribute("aria-expanded", "true");
            return;
          }
          var near = nearestCinemasSmart(res.lat, res.lon, 8);
          if (!near.length) {
            box.innerHTML = '<div class="map-suggest-empty">Nessun cinema vicino a “' + esc(res.label) + '”.</div>';
            currentSuggestions = [];
            box.hidden = false;
            inp.setAttribute("aria-expanded", "true");
            return;
          }
          var items = near.map(function (x) { return { kind: "cinema", venue: x.v, dist: x.dist }; });
          paintSuggestions(box, items, res.label);
        });
      }, 320);
      return;
    }
    box.innerHTML = '<div class="map-suggest-empty">Nessun cinema trovato</div>';
    currentSuggestions = [];
    box.hidden = false;
    var inpEmpty = $("mapCity");
    if (inpEmpty) inpEmpty.setAttribute("aria-expanded", "true");
  }

  function selectCinema(v) {
    if (!v || !map) return;
    searchSeq++;
    catFilter = "cinema";
    updateChips();
    hideSuggestions();
    var inp = $("mapCity");
    if (inp) inp.value = v.name;
    if (map.flyTo) map.flyTo([v.lat, v.lon], 15, { duration: 0.8, easeLinearity: 0.25 });
    else map.setView([v.lat, v.lon], 15);
    showVenueSheet(v, { noPan: true });
    if (map.once) map.once("moveend", updateMarkers);
    setTimeout(updateMarkers, 900);
  }

  function selectCity(g) {
    if (!g || !map) return;
    searchSeq++;
    catFilter = "cinema";
    updateChips();
    hideSuggestions();
    clearRoute();
    closeSheet();
    var inp = $("mapCity");
    if (inp) inp.value = g.name;
    if (g.count === 1 && g.cinemas && g.cinemas[0]) {
      selectCinema(g.cinemas[0]);
      return;
    }
    var pts = g.cinemas.map(function (v) { return [v.lat, v.lon]; });
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 15 });
    setTimeout(updateMarkers, 80);
    toast("🎬 " + g.count + " cinema a " + g.name);
  }

  function selectSuggestion(item) {
    if (!item) return;
    if (item.kind === "city") selectCity(item.group);
    else selectCinema(item.venue);
  }

  function showSearchMatches(matches, nearLabel) {
    if (!matches || !matches.length) return;
    if (userLoc) {
      matches = matches.slice().sort(function (a, b) {
        return haversine(userLoc, { lat: a.lat, lon: a.lon }) - haversine(userLoc, { lat: b.lat, lon: b.lon });
      });
    }
    if (matches.length === 1) { selectCinema(matches[0]); return; }
    catFilter = "cinema";
    updateChips();
    clearRoute();
    closeSheet();
    var pts = matches.map(function (v) { return [v.lat, v.lon]; });
    map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 15 });
    setTimeout(updateMarkers, 80);
    hideSuggestions();
    if (nearLabel) toast("🎬 " + matches.length + " cinema vicini a " + nearLabel);
    else toast("🎬 " + matches.length + " cinema trovati");
  }

  function search(q) {
    q = (q || "").trim();
    if (!q || !map) return;
    if (!cinemasLoaded) {
      toast(cinemasError ? "Cinema non disponibili." : "Carico i cinema…");
      return;
    }
    var nq = norm(q).trim();
    var seq = ++searchSeq;
    var matches = searchCinemas(q);
    if (matches.length) {
      showSearchMatches(matches.slice(0, 30), null);
      return;
    }
    if (nq.length >= 3 && !isFoodQuery(nq)) {
      hideSuggestions();
      toast('Cerco cinema vicino a "' + q + '"…');
      geocodeQuery(q, function (res) {
        if (seq !== searchSeq) return;
        if (!res) { toast('Nessun cinema trovato per "' + q + '".'); return; }
        var near = nearestCinemasSmart(res.lat, res.lon, 8);
        if (!near.length) { toast('Nessun cinema trovato per "' + q + '".'); return; }
        showSearchMatches(near.map(function (x) { return x.v; }), res.label);
      });
      return;
    }
    hideSuggestions();
    toast('Nessun cinema trovato per "' + q + '".');
  }

  /* ---------- Interfaccia mappa ---------- */

  function updateChips() {
    var btns = document.querySelectorAll("[data-mapcat]");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-mapcat") === catFilter;
      btns[i].classList.toggle("on", on);
      btns[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    var rs = $("mapRadius");
    if (rs) {
      var opts = catFilter === "cinema"
        ? [[30000, "30 km"], [40000, "40 km"], [50000, "50 km"], [80000, "80 km"]]
        : [[10000, "10 km"], [25000, "25 km"], [50000, "50 km"]];
      var cur = catFilter === "cinema" ? cinemaRadius : radius;
      var sig = catFilter + ":" + opts.map(function (o) { return o[0]; }).join(",");
      if (rs.getAttribute("data-opts") !== sig) {
        rs.innerHTML = opts.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join("");
        rs.setAttribute("data-opts", sig);
      }
      rs.value = String(cur);
      rs.style.display = "";
      rs.setAttribute("aria-label", catFilter === "cinema" ? "Raggio ricerca cinema" : "Raggio ristoranti");
    }
  }

  function onMapMove() {
    updateZoomClass();
    clearTimeout(moveTimer);
    moveTimer = setTimeout(updateMarkers, 90);
  }

  function bindUiOnce() {
    var cityBtn = $("mapCityBtn");
    if (cityBtn) cityBtn.addEventListener("click", function () {
      var inp = $("mapCity");
      search(inp ? inp.value : "");
    });
    var cityInput = $("mapCity");
    if (cityInput) {
      cityInput.addEventListener("input", function () { renderSuggestions(cityInput.value || ""); });
      cityInput.addEventListener("focus", function () { if ((cityInput.value || "").trim()) renderSuggestions(cityInput.value); });
      cityInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          if (currentSuggestions.length === 1) selectSuggestion(currentSuggestions[0]);
          else search(cityInput.value || "");
        } else if (e.key === "Escape") {
          hideSuggestions();
        }
      });
      cityInput.addEventListener("blur", function () { setTimeout(hideSuggestions, 160); });
    }
    var suggest = $("mapSuggest");
    if (suggest) {
      suggest.addEventListener("mousedown", function (e) { e.preventDefault(); });
      suggest.addEventListener("click", function (e) {
        var target = e.target;
        while (target && target !== suggest && !target.getAttribute("data-suggest-index")) target = target.parentNode;
        if (!target || target === suggest) return;
        var idx = Number(target.getAttribute("data-suggest-index"));
        var item = isFinite(idx) ? currentSuggestions[idx] : null;
        if (item) selectSuggestion(item);
      });
    }
    var recenter = $("mapRecenter");
    if (recenter) recenter.addEventListener("click", function () { centerOnUser(true); });
    var italy = $("mapItaly");
    if (italy) italy.addEventListener("click", function () {
      if (!map) return;
      map.fitBounds(ITALY_BOUNDS, { padding: [12, 12] });
      setTimeout(updateMarkers, 60);
    });
    var routeCancel = $("mapRouteCancel");
    if (routeCancel) routeCancel.addEventListener("click", function () {
      clearRoute();
      if (selectedVenue) paintRouteIdle(selectedVenue);
      toast("Percorso chiuso");
    });
    var catBtns = document.querySelectorAll("[data-mapcat]");
    for (var i = 0; i < catBtns.length; i++) {
      catBtns[i].addEventListener("click", function () {
        var next = this.getAttribute("data-mapcat") || "cinema";
        if (next === catFilter) return;
        catFilter = next;
        hideSuggestions();
        clearRoute();
        closeSheet();
        updateChips();
        updateMarkers();
        if (catFilter === "restaurant" && !foodLoading) queryFood(false);
      });
    }
    var radiusSel = $("mapRadius");
    if (radiusSel) {
      radiusSel.value = String(radius);
      radiusSel.addEventListener("change", function () {
        var val = parseInt(radiusSel.value, 10) || 10000;
        if (catFilter === "cinema") {
          cinemaRadius = val;
          updateMarkers();
          return;
        }
        radius = val;
        foodKey = "";
        queryFood(false);
        updateMarkers();
      });
    }
    var closeBtn = $("mapSheetClose");
    if (closeBtn) closeBtn.addEventListener("click", closeSheet);
    var sheet = $("mapSheet");
    if (sheet) attachSwipe(sheet);
  }

  function initMapDom() {
    if (map) return;
    var container = $("mapContainer");
    if (!container || !window.L) return;
    map = L.map(container, { zoomControl: false, minZoom: 4, preferCanvas: true })
      .setView([42.3, 12.4], 6);
    if (L.canvas) canvasRenderer = L.canvas({ padding: 0.5 });
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(map);

    if (!cinemasSubscribed && window.CinemasData && typeof window.CinemasData.onChange === "function") {
      cinemasSubscribed = true;
      window.CinemasData.onChange(function () {
        if (!cinemasLoaded) return;
        syncCinemas();
      });
    }

    bindUiOnce();
    updateChips();
    updateZoomClass();
    map.on("moveend", onMapMove);
    map.on("zoomend", function () { updateZoomClass(); onMapMove(); });
    map.on("click", function () { if (selectedVenue) closeSheet(); });

    invalidateMap();
    loadCinemas();
    setTimeout(function () { centerOnUser(false); }, 250);
  }

  function invalidateMap() {
    if (!map) return;
    var run = function () { try { map.invalidateSize({ animate: false }); } catch (e) {} };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run); else setTimeout(run, 0);
    setTimeout(run, 120);
  }

  function init() {
    if (map) { invalidateMap(); return; }
    loadLeaflet(function () { setTimeout(initMapDom, 0); });
  }

  function open() {
    if (!map) { init(); return; }
    invalidateMap();
    if (!userLoc && !searchLoc) centerOnUser(false);
    updateMarkers();
  }

  function openCinemaWithRoute(record, origin) {
    if (!record) return;
    var venue = fromCinemaRecord(record);
    if (!venue || !isFinite(venue.lat) || !isFinite(venue.lon)) return;
    var fallback = origin && isFinite(origin.lat) && isFinite(origin.lon) ? { lat: Number(origin.lat), lon: Number(origin.lon) } : null;
    var start = function () {
      if (!map) { setTimeout(start, 80); return; }
      catFilter = "cinema";
      updateChips();
      selectCinema(venue);
      setTimeout(function () { startRoute(venue, fallback); }, 550);
    };
    if (map) { start(); return; }
    init();
    var tries = 0;
    var iv = setInterval(function () {
      if (map) { clearInterval(iv); start(); }
      else if (++tries > 120) clearInterval(iv);
    }, 80);
  }

  window.VerveMap = {
    init: init,
    open: open,
    getMap: function () { return map; },
    getUserLoc: function () { return userLoc ? { lat: userLoc.lat, lon: userLoc.lon } : null; },
    openCinemaWithRoute: openCinemaWithRoute
  };
})();
