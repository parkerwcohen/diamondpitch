import type { Pool } from "pg";
import webpush from "web-push";

export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export interface PushMessage { title: string; body: string; url: string; tag: string }
/** Returns the push service's HTTP status code. */
export type PushSender = (target: PushTarget, msg: PushMessage) => Promise<number>;

export interface PushReport { sent: number; gone: number; failed: number; retrying: number }
const MAX_ATTEMPTS = 5;

/** Real sender: VAPID-signed, encrypted Web Push (works with Apple, Google and Mozilla push services). */
export function vapidSender(env: NodeJS.ProcessEnv = process.env): PushSender {
  const pub = env.VAPID_PUBLIC_KEY, priv = env.VAPID_PRIVATE_KEY, subject = env.VAPID_SUBJECT;
  if (!pub || !priv || !subject) throw new Error("Push is off: set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (npm run worker -- vapid-keys)");
  webpush.setVapidDetails(subject, pub, priv);
  return async (t, msg) => {
    try {
      const r = await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, JSON.stringify(msg), { TTL: 3600, urgency: "normal" });
      return r.statusCode;
    } catch (e) {
      if (e instanceof webpush.WebPushError) return e.statusCode;
      throw e;
    }
  };
}

/** Where tapping the notification should go. */
export function urlFor(type: string, data: Record<string, unknown>): string {
  if (typeof data.gameId === "string") return `/games/${data.gameId}`;
  if (type === "party_invite" && typeof data.code === "string") return `/parties/join/${data.code}`;
  if ((type === "friend_request" || type === "friend_accepted")) return "/friends";
  if (type === "friend_passed_you" || type === "competition_won") return "/leaderboards";
  return "/notifications";
}

/**
 * Send queued pushes. Rows are claimed with SKIP LOCKED so several workers can run at once
 * without sending anything twice. 404/410 means the fan uninstalled or revoked: the device is forgotten.
 */
export async function sendPendingPush(pool: Pool, send: PushSender, opts: { batch?: number } = {}): Promise<PushReport> {
  const report: PushReport = { sent: 0, gone: 0, failed: 0, retrying: 0 };
  const c = await pool.connect();
  try {
    await c.query("begin");
    const rows = (await c.query(
      `select o.id, o.attempts, s.id as sub_id, s.endpoint, s.p256dh, s.auth, n.type, n.title, n.body, n.data, n.read_at
         from public.push_outbox o
         join public.push_subscriptions s on s.id = o.subscription_id
         join public.notifications n on n.id = o.notification_id
        where o.status = 'pending'
        order by o.id
        limit $1
        for update of o skip locked`, [opts.batch ?? 200],
    )).rows;
    for (const r of rows) {
      if (r.read_at) { // already seen in the app: don't buzz the phone
        await c.query(`update public.push_outbox set status = 'sent', sent_at = now(), last_error = 'read_in_app' where id = $1`, [r.id]);
        continue;
      }
      let code: number; let err: string | null = null;
      try {
        code = await send({ endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth },
          { title: r.title, body: r.body ?? "", url: urlFor(r.type, r.data ?? {}), tag: r.type });
      } catch (e) { code = 0; err = e instanceof Error ? e.message : String(e); }
      if (code >= 200 && code < 300) {
        await c.query(`update public.push_outbox set status = 'sent', sent_at = now(), attempts = attempts + 1 where id = $1`, [r.id]);
        await c.query(`update public.push_subscriptions set failures = 0, last_success_at = now() where id = $1`, [r.sub_id]);
        report.sent++;
      } else if (code === 404 || code === 410) {
        await c.query(`update public.push_outbox set status = 'gone', attempts = attempts + 1, last_error = $2 where id = $1`, [r.id, `HTTP ${code}`]);
        await c.query(`delete from public.push_subscriptions where id = $1`, [r.sub_id]); // cascades its other queued pushes
        report.gone++;
      } else {
        const final = r.attempts + 1 >= MAX_ATTEMPTS || (code >= 400 && code < 500 && code !== 429);
        await c.query(`update public.push_outbox set status = $2, attempts = attempts + 1, last_error = $3 where id = $1`,
          [r.id, final ? "failed" : "pending", err ?? `HTTP ${code}`]);
        await c.query(`update public.push_subscriptions set failures = failures + 1 where id = $1`, [r.sub_id]);
        if (final) report.failed++; else report.retrying++;
      }
    }
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
  return report;
}
