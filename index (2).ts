// Verve · login con blocco dopo 5 errori per 5 minuti.
// Deploy: supabase functions deploy auth-login
// Secrets: SUPABASE_SERVICE_ROLE_KEY (obbligatorio), APP_ORIGIN (consigliato).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const ALLOWED = (Deno.env.get("APP_ORIGIN") ?? "*")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function cors(req: Request) {
  const origin = req.headers.get("origin") ?? "";
  const allow = ALLOWED.includes("*") || ALLOWED.includes(origin) ? (ALLOWED.includes("*") ? "*" : origin) : ALLOWED[0] ?? "null";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin"
  };
}
function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}
async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 5 * 60 * 1000;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { error: "method_not_allowed" });

  let email = "";
  let password = "";
  try {
    const body = await req.json();
    email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    password = typeof body.password === "string" ? body.password : "";
  } catch {
    return json(req, 400, { error: "invalid_input" });
  }
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || password.length < 8 || password.length > 72) {
    return json(req, 400, { error: "invalid_input" });
  }

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );

  const key = await sha256(email);
  const now = Date.now();
  const row = await admin.from("login_attempts").select("*").eq("key", key).maybeSingle();
  const rec = row.data as { fails: number; first_at: string; blocked_until: string | null } | null;

  if (rec?.blocked_until && new Date(rec.blocked_until).getTime() > now) {
    return json(req, 429, {
      error: "locked",
      retryAfter: Math.ceil((new Date(rec.blocked_until).getTime() - now) / 1000)
    });
  }

  let fails = rec?.fails ?? 0;
  let firstAt = rec ? new Date(rec.first_at).getTime() : now;
  if (now - firstAt > WINDOW_MS) {
    fails = 0;
    firstAt = now;
  }

  const signIn = await admin.auth.signInWithPassword({ email, password });
  if (signIn.error || !signIn.data.session) {
    fails += 1;
    const blocked = fails >= MAX_FAILS ? new Date(now + BLOCK_MS).toISOString() : null;
    await admin.from("login_attempts").upsert({
      key,
      fails,
      first_at: new Date(firstAt).toISOString(),
      blocked_until: blocked
    });
    return json(req, blocked ? 429 : 401, {
      error: blocked ? "locked" : "invalid_credentials",
      retryAfter: blocked ? Math.ceil(BLOCK_MS / 1000) : 0
    });
  }

  await admin.from("login_attempts").delete().eq("key", key);
  return json(req, 200, {
    access_token: signIn.data.session.access_token,
    refresh_token: signIn.data.session.refresh_token
  });
});
