import { NextResponse } from "next/server";
import { z } from "zod";
import { bearer, callerClient, serviceClient } from "@/lib/server-admin";

export const runtime = "nodejs";
const Body = z.object({ userId: z.string().uuid(), hours: z.number().int().min(0).max(24 * 365), reason: z.string().trim().min(3).max(500) });

/**
 * Suspend (or lift a suspension on) a fan. The database checks the caller is a moderator or admin
 * and records it in the audit log; then the login is banned with the service key, so the fan is
 * signed out within an hour (when their session token expires) and can't sign back in.
 */
export async function POST(req: Request) {
  const token = bearer(req);
  if (!token) return NextResponse.json({ ok: false, reason: "not_authenticated" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, reason: "invalid" }, { status: 400 });
  const svc = serviceClient();
  if (!svc) return NextResponse.json({ ok: false, reason: "not_configured" }, { status: 500 });

  const { userId, hours, reason } = parsed.data;
  const rec = await callerClient(token).rpc("admin_set_suspension", { p_user: userId, p_hours: hours, p_reason: reason });
  const r = rec.data as { ok: boolean; reason?: string } | null;
  if (rec.error || !r) return NextResponse.json({ ok: false, reason: "failed" }, { status: 500 });
  if (!r.ok) return NextResponse.json(r, { status: r.reason === "forbidden" ? 403 : 400 });

  const ban = await svc.auth.admin.updateUserById(userId, { ban_duration: hours === 0 ? "none" : `${hours}h` });
  if (ban.error) return NextResponse.json({ ok: false, reason: "auth_update_failed" }, { status: 500 });
  return NextResponse.json({ ok: true, until: (r as { until?: string }).until ?? null });
}
