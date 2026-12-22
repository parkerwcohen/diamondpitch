import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { makePool } from "@dp/worker";

export const runtime = "nodejs";
const pool = makePool();

/**
 * Delete my account. The ledger is append-only (league and leaderboard history must
 * stay consistent), so we anonymize the profile, free the email and block the login.
 * Needs SUPABASE_SERVICE_ROLE_KEY on the server; never exposed to the browser.
 */
export async function POST(req: Request) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const body = (await req.json().catch(() => ({}))) as { confirm?: string };
  if (!token) return NextResponse.json({ ok: false, reason: "not_authenticated" }, { status: 401 });
  if (body.confirm !== "DELETE") return NextResponse.json({ ok: false, reason: "confirmation_required" }, { status: 400 });
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) return NextResponse.json({ ok: false, reason: "not_configured" }, { status: 500 });

  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return NextResponse.json({ ok: false, reason: "not_authenticated" }, { status: 401 });
  const id = data.user.id;

  await pool.query(`select public.anonymize_profile($1)`, [id]);
  await pool.query(
    `insert into public.audit_log (actor, action, entity, entity_id, details) values ($1, 'account_deleted', 'user', $1, '{}')`,
    [id],
  );
  const upd = await admin.auth.admin.updateUserById(id, {
    email: `deleted-${id}@deleted.invalid`,
    email_confirm: true,
    ban_duration: "876000h", // ~100 years: the login can never be used again
    user_metadata: {},
  });
  if (upd.error) return NextResponse.json({ ok: false, reason: "auth_update_failed" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
