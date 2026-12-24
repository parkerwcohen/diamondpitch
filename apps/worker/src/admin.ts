import type pg from "pg";
import type { GameEngine } from "./engine";

/** Carry out void requests made in the admin screen. Safe to run from several workers (SKIP LOCKED). */
export async function processAdminCommands(pool: pg.Pool, engine: GameEngine, limit = 20): Promise<{ done: number; failed: number }> {
  let done = 0, failed = 0;
  for (let i = 0; i < limit; i++) {
    const c = await pool.connect();
    try {
      await c.query("begin");
      const r = await c.query(
        `select id, kind, at_bat_id, reason, requested_by from public.admin_commands where status = 'pending' order by id limit 1 for update skip locked`,
      );
      if (!r.rowCount) { await c.query("rollback"); break; }
      const cmd = r.rows[0];
      let result: { ok: boolean; reason?: string; error?: string; reversed?: number };
      try {
        result = await engine.adminVoidAtBat(cmd.at_bat_id, cmd.reason, `admin:${cmd.requested_by}`);
      } catch (err) {
        result = { ok: false, error: String((err as Error).message).slice(0, 300) };
      }
      await c.query(`update public.admin_commands set status = $2, result = $3, done_at = now() where id = $1`,
        [cmd.id, result.ok ? "done" : "failed", JSON.stringify(result)]);
      await c.query("commit");
      if (result.ok) done++; else failed++;
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
  return { done, failed };
}

/** Bootstrap: make a fan an admin from the command line (service role). The admin screen handles the rest. */
export async function grantAdmin(pool: pg.Pool, username: string, role: "admin" | "moderator" = "admin"): Promise<boolean> {
  const r = await pool.query(
    `insert into public.admins (user_id, role, granted_by)
     select id, $2, 'cli' from public.profiles where lower(username) = lower($1) and deleted_at is null
     on conflict (user_id) do update set role = excluded.role returning user_id`,
    [username, role],
  );
  if (r.rowCount) await pool.query(`insert into public.audit_log (actor, action, entity, entity_id, details) values ('cli', 'set_role', 'user', $1, $2)`, [r.rows[0].user_id, JSON.stringify({ role })]);
  return Boolean(r.rowCount);
}
