/* Verve · livello account e dati.
   Regole applicate:
   - Le password non passano mai da questo file: le gestisce Supabase Auth.
   - I token di sessione stanno in sessionStorage, non in localStorage.
   - La libreria vive solo su Postgres, protetta da Row Level Security.
   - Il link pubblico usa solo lo slug casuale, mai email o id. */
(function () {
  "use strict";

  var cfg = window.VERVE_CONFIG || {};
  var SB_URL = typeof cfg.SUPABASE_URL === "string" ? cfg.SUPABASE_URL.trim() : "";
  var SB_KEY = typeof cfg.SUPABASE_ANON_KEY === "string" ? cfg.SUPABASE_ANON_KEY.trim() : "";
  var configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(SB_URL) && SB_KEY.length > 40;

  var client = null;
  var session = null;
  var profile = null;
  var ready = false;
  var subs = new Set();
  var errorHook = null;
  var authEventHook = null;

  function state() {
    return {
      configured: configured,
      ready: ready,
      session: session,
      user: session ? session.user : null,
      profile: profile,
      slug: profile ? profile.slug : "",
      email: session && session.user ? session.user.email || "" : ""
    };
  }
  function emit() {
    subs.forEach(function (fn) { try { fn(state()); } catch (e) {} });
  }
  function on(fn) {
    subs.add(fn);
    if (ready) fn(state());
    return function () { subs.delete(fn); };
  }
  function setErrorHook(fn) { errorHook = typeof fn === "function" ? fn : null; }
  function setAuthEventHook(fn) { authEventHook = typeof fn === "function" ? fn : null; }
  function fail(code, detail) {
    var err = new Error(code);
    err.code = code;
    err.detail = detail || "";
    if (errorHook) { try { errorHook(code); } catch (e) {} }
    return err;
  }

  function isEmail(v) {
    return typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
  }
  function validPassword(v) {
    return typeof v === "string" && v.length >= 8 && v.length <= 72;
  }

  /* ---------- session ---------- */
  async function refreshProfile() {
    if (!client || !session) { profile = null; return null; }
    var res = await client
      .from("profiles")
      .select("username,slug,avatar_url,xp_total,xp_day,xp_today,duel,week")
      .eq("id", session.user.id)
      .single();
    if (res.error) { profile = null; return null; }
    profile = res.data;
    return profile;
  }

  async function start() {
    if (ready) return state();
    if (!configured || !window.supabase || typeof window.supabase.createClient !== "function") {
      ready = true; emit(); return state();
    }
    client = window.supabase.createClient(SB_URL, SB_KEY, {
      auth: {
        storage: window.sessionStorage, // token fuori da localStorage
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: "pkce"
      }
    });
    var got = await client.auth.getSession();
    session = got && got.data ? got.data.session : null;
    if (session) await refreshProfile();
    ready = true; emit();
    client.auth.onAuthStateChange(function (event, s) {
      session = s;
      if (authEventHook) { try { authEventHook(event, s); } catch (e) {} }
      // Chiamata fuori dal lock di GoTrue.
      setTimeout(function () {
        (s ? refreshProfile() : Promise.resolve(null)).then(function () { emit(); });
      }, 0);
    });
    return state();
  }

  /* ---------- auth ---------- */
  function redirectTo() {
    return window.location.origin + window.location.pathname;
  }

  async function signUp(email, password, username) {
    if (!client) throw fail("not_configured");
    if (!isEmail(email)) throw fail("invalid_email");
    if (!validPassword(password)) throw fail("weak_password");
    var name = String(username || "").trim();
    if (name.length < 2 || name.length > 32) throw fail("invalid_username");
    var res = await client.auth.signUp({
      email: email.trim(),
      password: password,
      options: { data: { username: name }, emailRedirectTo: redirectTo() }
    });
    if (res.error) throw fail("signup_failed", res.error.message);
    var u = res.data && res.data.user;
    if (u && (!u.identities || !u.identities.length)) throw fail("email_exists");
    return res.data;
  }

  async function signInWithGoogle() {
    if (!client) throw fail("not_configured");
    var res = await client.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: redirectTo(), queryParams: { prompt: "select_account" } }
    });
    if (res.error) throw fail("oauth_failed", res.error.message);
    return res.data;
  }

  async function signInWithPassword(email, password) {
    if (!client) throw fail("not_configured");
    if (!isEmail(email)) throw fail("invalid_email");
    if (!validPassword(password)) throw fail("weak_password");
    // Accesso diretto con Supabase Auth (principale). Edge Function solo best-effort, non blocca.
    try {
      fetch(SB_URL + "/functions/v1/auth-login", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: SB_KEY, Authorization: "Bearer " + SB_KEY },
        body: JSON.stringify({ email: email.trim().toLowerCase(), password: password })
      }).catch(function () {});
    } catch (e) {}
    var fb = await client.auth.signInWithPassword({ email: email.trim(), password: password });
    if (fb.error) {
      var msg = String((fb.error && fb.error.message) || "");
      var low = msg.toLowerCase();
      if (low.indexOf("email not confirmed") !== -1 || (fb.error && fb.error.code === "email_not_confirmed")) throw fail("email_not_confirmed", msg);
      if (low.indexOf("invalid") !== -1 && low.indexOf("credential") !== -1) throw fail("invalid_credentials", msg);
      throw fail("login_failed", msg);
    }
    session = fb.data.session;
    await refreshProfile();
    emit();
    return fb.data.session;
  }

  async function signOut() {
    if (!client) return;
    await client.auth.signOut();
    session = null; profile = null;
    emit();
  }

  async function requestPasswordReset(email) {
    if (!client) throw fail("not_configured");
    if (!isEmail(email)) throw fail("invalid_email");
    var res = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: redirectTo() });
    if (res.error) throw fail("reset_failed", res.error.message);
    return res.data;
  }

  async function resendConfirmation(email) {
    if (!client) throw fail("not_configured");
    if (!isEmail(email)) throw fail("invalid_email");
    var res = await client.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo: redirectTo() } });
    if (res.error) throw fail("resend_failed", res.error.message);
    return res.data;
  }

  async function updatePassword(password) {
    if (!client) throw fail("not_configured");
    if (!session) throw fail("not_authenticated");
    if (!validPassword(password)) throw fail("weak_password");
    var res = await client.auth.updateUser({ password: password });
    if (res.error) throw fail("password_update_failed", res.error.message);
    return res.data;
  }

  /* ---------- profile ---------- */
  async function updateProfile(patch) {
    if (!client || !session) throw fail("not_authenticated");
    var body = {};
    if (typeof patch.username === "string") {
      var name = patch.username.trim();
      if (name.length < 2 || name.length > 32) throw fail("invalid_username");
      body.username = name;
    }
    if (typeof patch.avatar_url === "string") {
      body.avatar_url = /^https:\/\//i.test(patch.avatar_url) ? patch.avatar_url : null;
    }
    if (patch.duel && typeof patch.duel === "object") body.duel = patch.duel;
    if (patch.week && typeof patch.week === "object") body.week = patch.week;
    if (!Object.keys(body).length) return profile;
    var res = await client.from("profiles").update(body).eq("id", session.user.id).select().single();
    if (res.error) throw fail("profile_update_failed", res.error.message);
    profile = res.data;
    emit();
    return profile;
  }

  async function uploadAvatar(file) {
    if (!client || !session) throw fail("not_authenticated");
    if (!file || !/^image\/(png|jpe?g|webp)$/i.test(file.type)) throw fail("invalid_image");
    if (file.size > 2 * 1024 * 1024) throw fail("image_too_large");
    var ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
    var path = session.user.id + "/avatar-" + Date.now() + "." + ext;
    var up = await client.storage.from("avatars").upload(path, file, { upsert: false, contentType: file.type });
    if (up.error) throw fail("upload_failed", up.error.message);
    var pub = client.storage.from("avatars").getPublicUrl(path);
    var url = pub.data.publicUrl;
    return updateProfile({ avatar_url: url });
  }

  async function revokeShare() {
    if (!client || !session) throw fail("not_authenticated");
    var res = await client.rpc("revoke_share");
    if (res.error) throw fail("revoke_failed", res.error.message);
    if (profile) profile.slug = res.data;
    emit();
    return res.data;
  }

  async function deleteAccount() {
    if (!client || !session) throw fail("not_authenticated");
    var token = session.access_token;
    var res = await fetch(SB_URL + "/functions/v1/delete-account", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SB_KEY, Authorization: "Bearer " + token },
      body: "{}"
    });
    if (!res.ok) throw fail("delete_failed");
    await client.auth.signOut();
    session = null; profile = null;
    emit();
  }

  /* ---------- library ---------- */
  async function pullLibrary() {
    if (!client || !session) return { rows: [], profile: null };
    var prof = await refreshProfile();
    var res = await client
      .from("library_items")
      .select("item_id,title,cat,status,added_at")
      .eq("user_id", session.user.id)
      .order("added_at", { ascending: false });
    if (res.error) throw fail("library_load_failed", res.error.message);
    return {
      profile: prof,
      rows: (res.data || []).map(function (r) {
        return {
          id: String(r.item_id),
          title: r.title,
          cat: r.cat,
          status: r.status,
          date: Date.parse(r.added_at) || Date.now()
        };
      })
    };
  }

  async function saveItem(entry) {
    if (!client || !session) throw fail("not_authenticated");
    var res = await client.from("library_items").upsert({
      user_id: session.user.id,
      item_id: String(entry.id),
      title: String(entry.title).slice(0, 160),
      cat: entry.cat,
      status: entry.status,
      added_at: new Date(entry.date || Date.now()).toISOString()
    }, { onConflict: "user_id,item_id" });
    if (res.error) throw fail("save_failed", res.error.message);
    return true;
  }

  async function deleteItem(id) {
    if (!client || !session) throw fail("not_authenticated");
    var res = await client.from("library_items").delete().eq("user_id", session.user.id).eq("item_id", String(id));
    if (res.error) throw fail("delete_item_failed", res.error.message);
    return true;
  }

  async function saveXp(xp) {
    if (!client || !session) return;
    var res = await client.from("profiles").update({
      xp_total: Math.max(0, Math.min(5, Number(xp.total) || 0)),
      xp_day: xp.day || null,
      xp_today: Math.max(0, Math.min(3, Number(xp.today) || 0))
    }).eq("id", session.user.id);
    if (res.error) throw fail("xp_save_failed", res.error.message);
  }

  function shareUrl() {
    if (!profile || !profile.slug) return "";
    var base = window.location.origin + window.location.pathname.replace(/[^/]*$/, "");
    return base + "libreria/" + encodeURIComponent(profile.slug);
  }
  function shareFallbackUrl() {
    if (!profile || !profile.slug) return "";
    var base = window.location.origin + window.location.pathname.replace(/[^/]*$/, "");
    return base + "libreria.html?slug=" + encodeURIComponent(profile.slug);
  }

  window.VerveAuth = {
    configured: configured,
    start: start,
    on: on,
    get: state,
    setErrorHook: setErrorHook,
    setAuthEventHook: setAuthEventHook,
    signUp: signUp,
    signInWithGoogle: signInWithGoogle,
    signInWithPassword: signInWithPassword,
    signOut: signOut,
    requestPasswordReset: requestPasswordReset,
    resendConfirmation: resendConfirmation,
    updatePassword: updatePassword,
    updateProfile: updateProfile,
    uploadAvatar: uploadAvatar,
    revokeShare: revokeShare,
    deleteAccount: deleteAccount,
    pullLibrary: pullLibrary,
    saveItem: saveItem,
    deleteItem: deleteItem,
    saveXp: saveXp,
    shareUrl: shareUrl,
    shareFallbackUrl: shareFallbackUrl,
    isEmail: isEmail,
    validPassword: validPassword
  };
})();
