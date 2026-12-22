import Link from "next/link";
import { serverSupabase } from "@/lib/server-supabase";
import { TeamBadge } from "@/components/TeamBadge";
import { AutoRefresh } from "@/components/AutoRefresh";
import { DevReplayPanel } from "@/components/DevReplayPanel";
import { PointsStrip } from "@/components/PointsStrip";
import { ChallengesCard } from "@/components/ChallengesCard";
import type { GameRow } from "@/lib/types";

export const dynamic = "force-dynamic";

const GAME_COLUMNS = `id, status, detailed_status, scheduled_start, official_date, inning, half, outs, balls, strikes, runners,
  home_score, away_score, current_at_bat_index, last_play_description, feed_state, paused_reason, is_replay,
  home:teams!games_home_team_id_fkey(abbreviation, name, short_name, provider_id),
  away:teams!games_away_team_id_fkey(abbreviation, name, short_name, provider_id),
  venue:venues(name)`;

function slateDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function shift(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const fmtDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const fmtTime = (iso: string) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date(iso)) + " ET";

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ date?: string; view?: string }> }) {
  const sp = await searchParams;
  const liveOnly = sp.view === "live";
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : slateDate();
  const sb = serverSupabase();
  const query = sb.from("games").select(GAME_COLUMNS).order("scheduled_start");
  const { data, error } = liveOnly ? await query.in("status", ["live", "delayed", "suspended"]) : await query.eq("official_date", date);
  const games = (data ?? []) as unknown as GameRow[];

  const live = games.filter((g) => ["live", "delayed", "suspended"].includes(g.status));
  const upcoming = games.filter((g) => ["scheduled", "pregame"].includes(g.status));
  const done = games.filter((g) => ["final", "postponed", "cancelled"].includes(g.status));

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={10} />
      <PointsStrip />
      <ChallengesCard />
      {liveOnly ? (
        <h1 className="text-2xl font-extrabold">Live now</h1>
      ) : (
        <div className="flex items-center justify-between">
          <Link href={`/?date=${shift(date, -1)}`} className="flex h-11 w-11 items-center justify-center rounded-full border border-line text-lg" aria-label="Previous day">‹</Link>
          <div className="text-center">
            <div className="text-xs uppercase tracking-widest text-muted">Schedule</div>
            <h1 className="text-xl font-extrabold">{fmtDate(date)}</h1>
          </div>
          <Link href={`/?date=${shift(date, 1)}`} className="flex h-11 w-11 items-center justify-center rounded-full border border-line text-lg" aria-label="Next day">›</Link>
        </div>
      )}

      {error && <p className="rounded-xl border border-loss/40 bg-loss/10 p-3 text-sm">Couldn&apos;t load games. Is Supabase running? ({error.message})</p>}

      {games.length === 0 && !error && (
        <div className="rounded-2xl border border-line bg-navy-900 p-5 text-sm text-muted">
          <p className="font-semibold text-white">No games {liveOnly ? "live right now" : "on this date"}.</p>
          <p className="mt-1">It&apos;s the offseason (and MLB is in a lockout). Start a replay of a real 2025 game below and play along as if it were live.</p>
        </div>
      )}

      <Section title="Live" games={live} />
      <Section title="Upcoming" games={upcoming} />
      <Section title="Final" games={done} />

      {process.env.NODE_ENV !== "production" && <DevReplayPanel />}
    </div>
  );
}

function Section({ title, games }: { title: string; games: GameRow[] }) {
  if (!games.length) return null;
  return (
    <section>
      <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-muted">{title}</h2>
      <ul className="space-y-2">
        {games.map((g) => (
          <li key={g.id}><GameCard g={g} /></li>
        ))}
      </ul>
    </section>
  );
}

function GameCard({ g }: { g: GameRow }) {
  const isLive = ["live", "delayed", "suspended"].includes(g.status);
  const showScore = isLive || g.status === "final";
  return (
    <Link href={`/games/${g.id}`} className="flex items-center gap-3 rounded-2xl border border-line bg-navy-900 p-3 active:scale-[.99] hover:border-accent/50">
      <div className="flex-1 space-y-1.5">
        {[g.away, g.home].map((t, i) => (
          <div key={t.abbreviation} className="flex items-center gap-2">
            <TeamBadge team={t} size="sm" />
            <span className="flex-1 font-semibold">{t.short_name ?? t.name}</span>
            {showScore && <span className="tabular text-lg font-bold">{i === 0 ? g.away_score : g.home_score}</span>}
          </div>
        ))}
      </div>
      <div className="w-24 text-right text-xs">
        {isLive ? (
          <>
            <div className="font-bold text-live">● {g.status === "live" ? "LIVE" : g.status.toUpperCase()}</div>
            {g.inning && <div className="text-muted">{g.half === "top" ? "Top" : "Bot"} {g.inning}</div>}
            <div className="mt-1 font-semibold text-accent">Play →</div>
          </>
        ) : g.status === "final" ? (
          <div className="font-semibold text-muted">Final</div>
        ) : g.status === "postponed" ? (
          <div className="font-semibold text-muted">Postponed</div>
        ) : (
          <div className="font-semibold">{fmtTime(g.scheduled_start)}</div>
        )}
        {g.is_replay && <div className="mt-1 inline-block rounded bg-navy-700 px-1.5 py-0.5 text-[10px] text-muted">REPLAY</div>}
      </div>
    </Link>
  );
}
