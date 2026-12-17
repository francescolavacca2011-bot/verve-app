// Verve · cancellazione completa dell'account.
// Deploy: supabase functions deploy delete-account
// Secrets: SUPABASE_SERVICE_ROLE_KEY (obbligatorio).
// Il client chiama questa funzione con il proprio token. Cancella avatar,
// profilo, libreria e utente auth. Nessun dato resta sul server.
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

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { error: "method_not_allowed" });

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return json(req, 401, { error: "not_authenticated" });

  // Verifica il token con il client anon, non con la service role.
  const asUser = createClient(SB_URL, ANON || SERVICE, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const who = await asUser.auth.getUser();
  const user = who.data.user;
  if (who.error || !user) return json(req, 401, { error: "not_authenticated" });

  const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

  // Avatar prima dell'utente (la policy richiede il suo id).
  const list = await admin.storage.from("avatars").list(user.id, { limit: 100 });
  if (list.data && list.data.length) {
    await admin.storage.from("avatars").remove(list.data.map((f) => `${user.id}/${f.name}`));
  }
  await admin.from("library_items").delete().eq("user_id", user.id);
  await admin.from("profiles").delete().eq("id", user.id);

  const del = await admin.auth.admin.deleteUser(user.id);
  if (del.error) return json(req, 500, { error: "delete_failed" });
  return json(req, 200, { deleted: true });
});
