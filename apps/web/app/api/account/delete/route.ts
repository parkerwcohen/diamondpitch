import { NextResponse } from "next/server";
import { bearer, serviceClient } from "@/lib/server-admin";

export const runtime = "nodejs";

/**
 * Delete my account. The ledger is append-only (league and leaderboard history must
 * stay consistent), so we anonymize the profile, free the email and block the login.
 * Needs SUPABASE_SERVICE_ROLE_KEY on the server; never exposed to the browser.
 */
export async function POST(req: Request) {
  const token = bearer(req);
  const body = (await req.json().catch(() => ({}))) as { confirm?: string };
  if (!token) return NextResponse.json({ ok: false, reason: "not_authenticated" }, { status: 401 });
  if (body.confirm !== "DELETE") return NextResponse.json({ ok: false, reason: "confirmation_required" }, { status: 400 });
  const admin = serviceClient();
  if (!admin) return NextResponse.json({ ok: false, reason: "not_configured" }, { status: 500 });

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return NextResponse.json({ ok: false, reason: "not_authenticated" }, { status: 401 });
  const id = data.user.id;

  const anon = await admin.rpc("anonymize_profile", { p_user: id });
  if (anon.error) return NextResponse.json({ ok: false, reason: "failed" }, { status: 500 });
  await admin.from("audit_log").insert({ actor: id, action: "account_deleted", entity: "user", entity_id: id, details: {} });
  const upd = await admin.auth.admin.updateUserById(id, {
    email: `deleted-${id}@deleted.invalid`,
    email_confirm: true,
    ban_duration: "876000h", // ~100 years: the login can never be used again
    user_metadata: {},
  });
  if (upd.error) return NextResponse.json({ ok: false, reason: "auth_update_failed" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
