// update-catalog.mjs — Aggiornamento giornaliero del catalogo Verve.
// Fonti: TMDB (film in sala, in uscita, popolari; serie TV) e RAWG (giochi).
// Se una chiave manca o una fonte fallisce, usa i dati già presenti in trends-daily.json.
import { readFile, writeFile, mkdir } from "node:fs/promises";

const REGIONS = [
  { c: "IT", lang: "it-IT", tmdbRegion: "IT", rawgOffset: 0 },
  { c: "FR", lang: "fr-FR", tmdbRegion: "FR", rawgOffset: 5 },
  { c: "ES", lang: "es-ES", tmdbRegion: "ES", rawgOffset: 10 },
  { c: "EN", lang: "en-GB", tmdbRegion: "GB", rawgOffset: 3 },
  { c: "GL", lang: "en-US", tmdbRegion: "US", rawgOffset: 0 }
];
const LIMIT = 50;
const TIMEOUT_MS = 20000;
const TMDB_KEY = (process.env.TMDB_API_KEY || "").trim();
const RAWG_KEY = (process.env.RAWG_API_KEY || "").trim();
const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

async function fetchJson(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...opts,
      signal: ctrl.signal,
      headers: { Accept: "application/json", ...(opts.headers || {}) }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split("?")[0]}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- TMDB: film e serie TV ---------- */

function tmdbUrl(path, params) {
  const u = new URL(`https://api.themoviedb.org/3${path}`);
  u.searchParams.set("api_key", TMDB_KEY);
  u.searchParams.set("language", params.language);
  u.searchParams.set("page", String(params.page || 1));
  if (params.region) u.searchParams.set("region", params.region);
  return u.toString();
}

function tmdbScore(raw, status, idx) {
  const pop = Number(raw.popularity || 0);
  const vote = Number(raw.vote_average || 0);
  const base = status === "now_playing"
    ? 100 - idx * 0.7
    : status === "upcoming"
      ? 98 - idx * 0.7
      : status === "on_the_air"
        ? 98 - idx * 0.7
        : 90 - idx * 0.45;
  const quality = 55 + Math.min(25, pop / 4) + Math.min(20, vote * 2);
  return clamp(Math.round(Math.max(base, quality)), 55, 100);
}

function mapTmdbMovie(raw, region, status, idx) {
  return {
    id: `tmdb-movie-${region.c}-${raw.id}`,
    c: region.c,
    cat: "movie",
    title: raw.title || raw.original_title || "Film",
    plat: status === "now_playing" ? "Al cinema" : status === "upcoming" ? "In uscita" : "Streaming",
    time: raw.runtime ? `${raw.runtime}m` : "",
    score: tmdbScore(raw, status, idx),
    releaseDate: raw.release_date || "",
    status,
    source: "tmdb",
    overview: raw.overview || "",
    poster: raw.poster_path ? `https://image.tmdb.org/t/p/w342${raw.poster_path}` : ""
  };
}

function mapTmdbTv(raw, region, status, idx) {
  const runtime = Array.isArray(raw.episode_run_time) && raw.episode_run_time[0] ? raw.episode_run_time[0] : 0;
  return {
    id: `tmdb-series-${region.c}-${raw.id}`,
    c: region.c,
    cat: "series",
    title: raw.name || raw.original_name || "Serie TV",
    plat: "Streaming",
    time: runtime ? `${runtime}m/ep` : "",
    score: tmdbScore(raw, status, idx),
    releaseDate: raw.first_air_date || "",
    status,
    source: "tmdb",
    overview: raw.overview || "",
    poster: raw.poster_path ? `https://image.tmdb.org/t/p/w342${raw.poster_path}` : ""
  };
}

async function fetchTmdbRegion(region) {
  const jobs = [
    { path: "/movie/now_playing", type: "movie", status: "now_playing", page: 1, params: { language: region.lang, region: region.tmdbRegion } },
    { path: "/movie/now_playing", type: "movie", status: "now_playing", page: 2, params: { language: region.lang, region: region.tmdbRegion } },
    { path: "/movie/upcoming", type: "movie", status: "upcoming", page: 1, params: { language: region.lang, region: region.tmdbRegion } },
    { path: "/movie/upcoming", type: "movie", status: "upcoming", page: 2, params: { language: region.lang, region: region.tmdbRegion } },
    { path: "/movie/popular", type: "movie", status: "popular", page: 1, params: { language: region.lang, region: region.tmdbRegion } },
    { path: "/tv/popular", type: "tv", status: "popular", page: 1, params: { language: region.lang } },
    { path: "/tv/on_the_air", type: "tv", status: "on_the_air", page: 1, params: { language: region.lang } }
  ];
  const results = await Promise.allSettled(jobs.map(j => fetchJson(tmdbUrl(j.path, { ...j.params, page: j.page }))));
  const priority = { now_playing: 3, upcoming: 2, on_the_air: 2, popular: 1 };
  const map = new Map();
  results.forEach((r, i) => {
    const job = jobs[i];
    if (r.status !== "fulfilled") {
      console.warn(`TMDB ${region.c} ${job.path} p${job.page}: ${r.reason?.message || r.reason}`);
      return;
    }
    const list = Array.isArray(r.value?.results) ? r.value.results : [];
    list.slice(0, 30).forEach((raw, idx) => {
      const item = job.type === "movie"
        ? mapTmdbMovie(raw, region, job.status, idx)
        : mapTmdbTv(raw, region, job.status, idx);
      const key = `${item.cat}:${raw.id}`;
      const prev = map.get(key);
      if (!prev || item.score > prev.score || (item.score === prev.score && priority[job.status] > priority[prev.status])) {
        map.set(key, item);
      }
    });
  });
  const items = [...map.values()];
  const movies = items.filter(x => x.cat === "movie")
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "it"))
    .slice(0, LIMIT);
  const series = items.filter(x => x.cat === "series")
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "it"))
    .slice(0, LIMIT);
  return [...movies, ...series];
}

async function fetchTmdbAll() {
  const out = [];
  for (const region of REGIONS) {
    try {
      const part = await fetchTmdbRegion(region);
      out.push(...part);
    } catch (e) {
      console.warn(`TMDB ${region.c}: ${e.message}`);
    }
  }
  return out;
}

/* ---------- RAWG: giochi ---------- */

function rawgUrl(params) {
  const u = new URL("https://api.rawg.io/api/games");
  u.searchParams.set("key", RAWG_KEY);
  u.searchParams.set("page_size", "40");
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

function mapRawgGame(raw, idx, hint) {
  const today = new Date().toISOString().slice(0, 10);
  const released = raw.released || "";
  const status = released && released > today ? "upcoming" : "released";
  const platforms = (raw.platforms || []).map(p => p.platform?.name).filter(Boolean);
  const plat = platforms.slice(0, 2).join(" / ") || "PC";
  const tags = (raw.tags || []).map(t => `${t.slug || ""} ${t.name || ""}`).join(" ").toLowerCase();
  const free = /free-to-play|free to play/.test(tags);
  const rating = Number(raw.rating || 0);
  const meta = Number(raw.metacritic || 0);
  const base = hint === "upcoming"
    ? 96 - idx * 0.6
    : hint === "new"
      ? 94 - idx * 0.5
      : hint === "top"
        ? 92 - idx * 0.4
        : 90 - idx * 0.45;
  const quality = 55 + Math.min(22, rating * 4) + Math.min(18, meta / 5);
  return {
    rawgId: raw.id,
    cat: "game",
    title: raw.name || "Game",
    plat,
    time: "",
    score: clamp(Math.round(Math.max(base, quality)), 55, 100),
    releaseDate: released,
    status,
    source: "rawg",
    gameType: free ? "free" : "paid",
    free,
    isFree: free,
    overview: raw.description_raw ? String(raw.description_raw).slice(0, 300) : "",
    poster: raw.background_image || ""
  };
}

async function fetchRawgAll() {
  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  const jobs = [
    { params: { ordering: "-added" }, hint: "popular" },
    { params: { ordering: "-released" }, hint: "new" },
    { params: { ordering: "-rating" }, hint: "top" },
    { params: { dates: `${today},${future}`, ordering: "-added" }, hint: "upcoming" }
  ];
  const results = await Promise.allSettled(jobs.map(j => fetchJson(rawgUrl(j.params))));
  const map = new Map();
  results.forEach((r, i) => {
    if (r.status !== "fulfilled") {
      console.warn(`RAWG ${jobs[i].hint}: ${r.reason?.message || r.reason}`);
      return;
    }
    const list = Array.isArray(r.value?.results) ? r.value.results : [];
    list.forEach((raw, idx) => {
      const item = mapRawgGame(raw, idx, jobs[i].hint);
      const prev = map.get(item.rawgId);
      if (!prev || item.score > prev.score) map.set(item.rawgId, item);
    });
  });
  const list = [...map.values()].sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "it"));
  const items = [];
  const freeGames = [];
  for (const region of REGIONS) {
    const start = list.length ? region.rawgOffset % list.length : 0;
    const rotated = [...list.slice(start), ...list.slice(0, start)];
    rotated.slice(0, LIMIT).forEach(g => {
      const item = { ...g, id: `rawg-${region.c}-${g.rawgId}`, c: region.c };
      delete item.rawgId;
      items.push(item);
      if (g.free) freeGames.push({ ...item });
    });
  }
  return { items, freeGames };
}

/* ---------- Fallback e salvataggio ---------- */

async function loadExisting() {
  try {
    const raw = await readFile("./trends-daily.json", "utf8");
    const data = JSON.parse(raw);
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

async function syncSupabase(items) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.log("Supabase: sync saltato (SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY mancanti).");
    return;
  }
  const now = new Date().toISOString();
  const rows = items.map(x => ({
    id: String(x.id),
    c: x.c,
    cat: x.cat,
    title: x.title,
    plat: x.plat || "",
    time: x.time || "",
    score: Number(x.score) || 0,
    game_type: x.gameType || "",
    release_date: x.releaseDate || null,
    status: x.status || "",
    source: x.source || "",
    payload: x,
    updated_at: now
  }));
  const chunkSize = 200;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const res = await fetch(`${SUPABASE_URL}/rest/v1/catalog_items?on_conflict=id`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify(chunk)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  console.log(`Supabase: ${rows.length} titoli sincronizzati in catalog_items.`);
}

async function main() {
  const existing = await loadExisting();

  let tmdbItems = [];
  if (TMDB_KEY) {
    try {
      tmdbItems = await fetchTmdbAll();
    } catch (e) {
      console.warn(`TMDB: ${e.message}`);
    }
  } else {
    console.warn("TMDB_API_KEY mancante: uso i dati esistenti per film e serie.");
  }

  let rawg = { items: [], freeGames: [] };
  if (RAWG_KEY) {
    try {
      rawg = await fetchRawgAll();
    } catch (e) {
      console.warn(`RAWG: ${e.message}`);
    }
  } else {
    console.warn("RAWG_API_KEY mancante: uso i dati esistenti per i giochi.");
  }

  const fallbackMoviesSeries = existing.filter(x => x.cat === "movie" || x.cat === "series");
  const fallbackGames = existing.filter(x => x.cat === "game");
  const moviesSeries = tmdbItems.length ? tmdbItems : fallbackMoviesSeries;
  const games = rawg.items.length ? rawg.items : fallbackGames;
  const items = [...moviesSeries, ...games];
  if (!items.length) {
    throw new Error("Nessun dato disponibile: controlla le chiavi API o trends-daily.json.");
  }

  const catalog = {
    updatedAt: new Date().toISOString(),
    source: {
      movies: tmdbItems.length ? "tmdb" : "existing",
      series: tmdbItems.length ? "tmdb" : "existing",
      games: rawg.items.length ? "rawg" : "existing"
    },
    items,
    freeGames: rawg.freeGames && rawg.freeGames.length ? rawg.freeGames : []
  };

  await mkdir("./data", { recursive: true });
  await writeFile("./data/catalog.json", JSON.stringify(catalog, null, 2) + "\n", "utf8");
  console.log(`Catalogo aggiornato: ${items.length} titoli (${moviesSeries.length} film/serie, ${games.length} giochi).`);

  try {
    await syncSupabase(items);
  } catch (e) {
    console.warn(`Supabase sync fallito: ${e.message}`);
  }
}

await main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
