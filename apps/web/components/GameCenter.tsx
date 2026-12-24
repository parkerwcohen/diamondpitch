"use client";
import Link from "next/link";
import { jitter, listen } from "@/lib/realtime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ensureSession, supabase } from "@/lib/supabase";
import { LABELS, type AtBatRow, type GameRow, type Outcome, type PredictionRow, type Snapshot, type SnapshotInputs, type StatLine } from "@/lib/types";
import { Diamond } from "./Diamond";
import { PartyButton } from "./PartyButton";
import { ShareButton } from "./ShareButton";
import { HomeRunCelebration } from "./Celebration";
import { RecapCard } from "./RecapCard";
import { Ticker } from "./Ticker";
import { PickTiles } from "./PickTiles";
import { TeamBadge } from "./TeamBadge";

const GAME_COLUMNS = `id, status, detailed_status, scheduled_start, official_date, inning, half, outs, balls, strikes, runners,
  home_score, away_score, current_at_bat_index, last_play_description, feed_state, paused_reason, is_replay,
  home:teams!games_home_team_id_fkey(abbreviation, name, short_name, provider_id),
  away:teams!games_away_team_id_fkey(abbreviation, name, short_name, provider_id),
  venue:venues(name)`;
const AB_COLUMNS = `id, at_bat_index, inning, half, state, outcome, result_code, result_description, void_reason, current_snapshot_id,
  batter:players!at_bats_batter_id_fkey(full_name, bats, throws, primary_position),
  pitcher:players!at_bats_pitcher_id_fkey(full_name, bats, throws, primary_position)`;

const REJECT_TEXT: Record<string, string> = {
  locked: "Too late: the first pitch has been thrown.",
  paused: "Predictions are paused right now.",
  rate_limited: "Slow down a little and try again.",
  no_odds: "Odds aren't ready yet.",
  not_authenticated: "Signing you in… try again.",
};

interface State {
  game: GameRow | null;
  atBats: AtBatRow[];
  snapshot: Snapshot | null;
  preds: PredictionRow[];
  points: number;
}

export function GameCenter({ gameId }: { gameId: string }) {
  const sb = supabase();
  const [userId, setUserId] = useState<string | null>(null);
  const [s, setS] = useState<State>({ game: null, atBats: [], snapshot: null, preds: [], points: 0 });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<Outcome | null | undefined>(undefined);
  const [toast, setToast] = useState<{ text: string; tone: "win" | "loss" | "info" } | null>(null);
  const [celebrate, setCelebrate] = useState<Outcome | null>(null);
  const [homer, setHomer] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const prevStatuses = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    const [g, abs, preds, pts] = await Promise.all([
      sb.from("games").select(GAME_COLUMNS).eq("id", gameId).single(),
      sb.from("at_bats").select(AB_COLUMNS).eq("game_id", gameId).order("at_bat_index", { ascending: false }).limit(12),
      sb.from("predictions").select("id, at_bat_id, outcome, points_if_correct, status, points_awarded, void_reason").eq("game_id", gameId),
      sb.from("point_transactions").select("points").eq("game_id", gameId),
    ]);
    if (g.error) { setLoadError(g.error.message); return; }
    const game = g.data as unknown as GameRow;
    const atBats = (abs.data ?? []) as unknown as AtBatRow[];
    const current = atBats.find((a) => a.at_bat_index === game.current_at_bat_index) ?? atBats[0];
    let snapshot: Snapshot | null = null;
    if (current?.current_snapshot_id) {
      const snap = await sb.from("odds_snapshots").select("id, probabilities, void_probability, multipliers, points, validated, inputs, model:model_versions(name)").eq("id", current.current_snapshot_id).single();
      snapshot = (snap.data as unknown as Snapshot) ?? null;
    }
    const predRows = (preds.data ?? []) as PredictionRow[];
    // Celebrate picks that just settled.
    for (const p of predRows) {
      const before = prevStatuses.current.get(p.id);
      if (before && before !== p.status && (p.status === "won" || p.status === "lost")) {
        if (p.status === "won") {
          setToast({ text: p.outcome === "HOME_RUN" ? `HOME RUN CALL! +${p.points_awarded}` : `CALLED IT. +${p.points_awarded}`, tone: "win" });
          setCelebrate(p.outcome);
          if (p.outcome === "HOME_RUN") setHomer(true);
        } else {
          setToast({ text: "Missed that one. Next batter!", tone: "loss" });
        }
      }
      prevStatuses.current.set(p.id, p.status);
    }
    setS({ game, atBats, snapshot, preds: predRows, points: (pts.data ?? []).reduce((a, r) => a + (r.points as number), 0) });
  }, [sb, gameId]);

  // Sign in (anonymously), sync clock, initial load.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const uid = await ensureSession();
        if (!alive) return;
        setUserId(uid);
        const t0 = Date.now();
        const { data } = await sb.rpc("server_now");
        const t1 = Date.now();
        if (data) setClockOffset(Date.parse(data as string) - (t0 + t1) / 2);
        await load();
      } catch (e) {
        setLoadError(String(e));
      }
    })();
    return () => { alive = false; };
  }, [sb, load]);

  // Live updates for this game (Broadcast). A new at-bat state reloads everything, including my picks and
  // points, so settlements show up too. Refetches are spread over ~1 s (thousands of phones watch one game);
  // a slow poll while the screen is visible is the safety net.
  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bump = () => { clearTimeout(timer); timer = jitter(load, 1000); };
    const stop = listen(`game:${gameId}`, { game: bump, at_bat: bump });
    const poll = setInterval(() => { if (document.visibilityState === "visible") load(); }, 30_000);
    const onFocus = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => { clearTimeout(timer); clearInterval(poll); stop(); document.removeEventListener("visibilitychange", onFocus); };
  }, [gameId, userId, load]);

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => { setToast(null); setCelebrate(null); setHomer(false); }, 2600); return () => clearTimeout(t); }, [toast]);

  const { game, atBats, snapshot, preds, points } = s;
  const current = useMemo(() => (game ? atBats.find((a) => a.at_bat_index === game.current_at_bat_index) ?? atBats[0] : undefined), [game, atBats]);
  const myPick = current ? preds.find((p) => p.at_bat_id === current.id && p.status !== "void") : undefined;
  const selected: Outcome | null = pending !== undefined ? pending : (myPick?.outcome ?? null);
  const paused = game?.feed_state !== "ok";
  const canPick = current?.state === "OPEN" && !paused;
  const lastDone = atBats.find((a) => a.state === "SETTLED" || a.state === "VOIDED");
  const recent = atBats.filter((a) => a.state === "SETTLED" || a.state === "VOIDED").slice(0, 8);

  async function onPick(o: Outcome) {
    if (!current || !canPick) return;
    const clear = selected === o;
    setPending(clear ? null : o);
    setMessage(null);
    const { data, error } = await sb.rpc("submit_prediction", { p_at_bat_id: current.id, p_outcome: clear ? null : o });
    const res = data as { ok: boolean; reason?: string } | null;
    if (error || !res?.ok) {
      setMessage(REJECT_TEXT[res?.reason ?? ""] ?? error?.message ?? "Couldn't save your pick.");
    } else {
      setMessage(clear ? "Pick cleared." : `Locked in: ${LABELS[o]}. Tap it again to clear.`);
    }
    await load();
    setPending(undefined);
  }

  if (loadError) return <p className="rounded-xl border border-loss/40 bg-loss/10 p-4 text-sm">Couldn&apos;t load this game: {loadError}</p>;
  if (!game) return <div className="animate-pulse space-y-3"><div className="h-28 rounded-2xl bg-navy-900" /><div className="h-64 rounded-2xl bg-navy-900" /></div>;

  const serverNow = now + clockOffset;
  const untilStart = Date.parse(game.scheduled_start) - serverNow;
  const isPre = game.status === "scheduled" || game.status === "pregame";
  const isFinal = game.status === "final";

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Link href="/" className="inline-flex min-h-11 items-center text-sm text-muted">‹ Games</Link>
        {!isFinal && game.status !== "cancelled" && game.status !== "postponed" && <PartyButton gameId={gameId} label={`${game.away.abbreviation} @ ${game.home.abbreviation} watch party`} />}
      </div>

      {/* Scoreboard */}
      <section className="rounded-2xl border border-line bg-navy-900 p-4" aria-label="Scoreboard">
        <div className="flex items-center justify-between">
          <TeamScore team={game.away} score={game.away_score} show={!isPre} />
          <div className="text-center">
            {isPre ? (
              <>
                <div className="text-[11px] uppercase tracking-widest text-muted">First pitch in</div>
                <div className="tabular text-2xl font-black" data-testid="countdown">{fmtCountdown(untilStart)}</div>
              </>
            ) : isFinal ? (
              <div className="text-sm font-bold text-muted">FINAL</div>
            ) : (
              <>
                <div className="text-xs font-bold text-live">● {game.status === "live" ? "LIVE" : game.status.toUpperCase()}</div>
                <div className="tabular text-lg font-black">{game.half === "top" ? "▲" : "▼"} {game.inning}</div>
              </>
            )}
            {game.is_replay && <div className="mt-1 text-[10px] text-muted">REPLAY</div>}
          </div>
          <TeamScore team={game.home} score={game.home_score} show={!isPre} right />
        </div>
        {!isPre && (
          <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
            <Diamond runners={game.runners} outs={game.outs} balls={game.balls} strikes={game.strikes} />
            <div className="text-right">
              <div className="text-[11px] uppercase tracking-widest text-muted">Your points</div>
              <div key={points} className="anim-pop text-2xl font-black"><Ticker value={points} testId="points" /></div>
            </div>
          </div>
        )}
      </section>

      {/* Status */}
      {paused ? (
        <div role="status" className="rounded-2xl border border-amber-400/50 bg-amber-400/10 p-3 text-sm font-semibold text-amber-200" data-testid="status">
          ⏸ Predictions paused {game.paused_reason === "feed_stale" ? "— waiting for the live feed" : game.paused_reason ? `— game ${game.paused_reason}` : ""}
        </div>
      ) : (
        <StatusBar current={current} myPick={myPick} isFinal={isFinal} isPre={isPre} />
      )}

      {/* Matchup */}
      {current && !isFinal && (
        <section className="grid grid-cols-2 gap-2" aria-label="Matchup">
          <PlayerCard role="At bat" p={current.batter} hand={current.batter?.bats ? `Bats ${current.batter.bats}` : ""}
            line={snapshot?.inputs?.batter ? splitLine(`vs ${snapshot.inputs.batter.vsHand}HP`, snapshot.inputs.batter.season) : null} />
          <PlayerCard role="Pitching" p={current.pitcher} hand={current.pitcher?.throws ? `Throws ${current.pitcher.throws}` : ""}
            line={snapshot?.inputs?.pitcher ? splitLine(`vs ${snapshot.inputs.pitcher.vsSide}HB`, snapshot.inputs.pitcher.season) : null} />
        </section>
      )}

      {/* Picks */}
      {!isFinal && (
        <section aria-label="Your pick" className="space-y-2">
          <PickTiles snapshot={current?.state === "OPEN" || current?.state === "LOCKED" ? snapshot : null} selected={selected} disabled={!canPick} onPick={onPick} celebrate={celebrate} />
          <div className="flex items-start justify-between gap-2 text-xs text-muted">
            <p aria-live="polite" data-testid="pick-message">{message ?? (canPick ? "Tap an outcome. Locks at the first pitch." : "")}</p>
            <button onClick={() => setShowInfo((v) => !v)} className="min-h-11 shrink-0 rounded-lg px-2 underline" aria-expanded={showInfo}>Odds info</button>
          </div>
          {showInfo && snapshot && (
            <div className="rounded-xl border border-line bg-navy-900 p-3 text-xs text-muted">
              <p><span className="font-semibold text-white">Model:</span> <span data-testid="model-name">{snapshot.model?.name ?? "?"}</span> {snapshot.validated
                ? <span className="ml-1 rounded bg-emerald-400/15 px-1.5 py-0.5 font-bold text-emerald-200" data-testid="validated">BACKTESTED</span>
                : <span className="ml-1 rounded bg-amber-400/20 px-1.5 py-0.5 font-bold text-amber-200" data-testid="validated">UNVALIDATED</span>}</p>
              {snapshot.model?.name === "v1" ? (
                <p className="mt-1">Built from this batter vs {snapshot.inputs?.batter?.vsHand === "L" ? "lefties" : "righties"} and this pitcher vs {snapshot.inputs?.pitcher?.vsSide === "L" ? "lefty" : "righty"} batters (this season to {snapshot.inputs?.asOf ?? "date"} plus last season), pulled toward league average when the sample is small, then adjusted for the ballpark and the base/out situation.</p>
              ) : (
                <p className="mt-1">League-average odds: every batter gets last season&apos;s league rates.</p>
              )}
              {snapshot.validated
                ? <p className="mt-1">Backtested means this model was replayed over a full past season it never saw and its chances matched what actually happened. It&apos;s still a game: no odds are a sure thing.</p>
                : <p className="mt-1">Unvalidated means these odds haven&apos;t passed our backtest yet. Treat them as a rough guide.</p>}
              <MatchupStats inputs={snapshot.inputs} />
              <p className="mt-1"><span className="font-semibold text-white">Void chance:</span> {(snapshot.void_probability * 100).toFixed(1)}%: hit by pitch, error, fielder&apos;s choice, sacrifice, catcher&apos;s interference. A voided at-bat scores nothing and doesn&apos;t count against you.</p>
              <p className="mt-1">Points = 10 × (0.90 ÷ probability). Odds are frozen when the at-bat opens.</p>
            </div>
          )}
        </section>
      )}

      {/* Last result */}
      {lastDone && (
        <section className="rounded-2xl border border-line bg-navy-900 p-3" aria-label="Last at-bat">
          <div className="text-[11px] uppercase tracking-widest text-muted">Last at-bat</div>
          <div className="mt-1 flex items-start justify-between gap-2">
            <p className="text-sm" data-testid="last-result">{lastDone.result_description ?? lastDone.result_code}</p>
            <ResultChip ab={lastDone} pred={preds.find((p) => p.at_bat_id === lastDone.id)} />
          </div>
          {(() => {
            const won = preds.find((p) => p.at_bat_id === lastDone.id && p.status === "won");
            return won ? <div className="mt-2 flex justify-end"><ShareButton kind="call" refId={won.id} label="Share: CALLED IT." /></div> : null;
          })()}
        </section>
      )}

      {isFinal && preds.some((p) => p.status === "won" || p.status === "lost") && <RecapCard gameId={gameId} />}

      {/* Recent plays */}
      {recent.length > 1 && (
        <section aria-label="Recent plays">
          <h2 className="mb-1 text-xs font-bold uppercase tracking-widest text-muted">Recent plays</h2>
          <ul className="divide-y divide-line rounded-2xl border border-line bg-navy-900">
            {recent.slice(1).map((ab) => (
              <li key={ab.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="text-muted tabular">{ab.half === "top" ? "▲" : "▼"}{ab.inning}</span>
                <span className="flex-1 truncate">{ab.batter?.full_name}: {ab.outcome ? LABELS[ab.outcome] : "Void"}</span>
                <ResultChip ab={ab} pred={preds.find((p) => p.at_bat_id === ab.id)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {homer && <HomeRunCelebration />}
      {toast && (
        <div role="status" className={`pointer-events-none fixed inset-x-0 top-20 z-30 mx-auto w-fit rounded-full px-5 py-3 text-lg font-black shadow-2xl anim-pop ${toast.tone === "win" ? "bg-win text-ink" : toast.tone === "loss" ? "bg-navy-700 text-white" : "bg-white text-ink"}`} data-testid="toast">
          {toast.text}
        </div>
      )}
    </div>
  );
}

function fmtCountdown(ms: number) {
  if (ms <= 0) return "0:00";
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

function TeamScore({ team, score, show, right }: { team: GameRow["home"]; score: number; show: boolean; right?: boolean }) {
  return (
    <div className={`flex items-center gap-2 ${right ? "flex-row-reverse text-right" : ""}`}>
      <TeamBadge team={team} size="lg" />
      <div>
        <div className="text-xs text-muted">{team.short_name ?? team.name}</div>
        {show && <div className="tabular text-3xl font-black">{score}</div>}
      </div>
    </div>
  );
}

/** One-line season split for the player cards, e.g. "vs LHP: 185 PA · 29.2% K". */
function splitLine(label: string, l: StatLine): string {
  return l.pa > 0 ? `${label}: ${l.pa} PA · ${rate(l.k, l.pa)} K` : `${label}: no PAs yet this season`;
}

function PlayerCard({ role, p, hand, line }: { role: string; p: AtBatRow["batter"]; hand: string; line: string | null }) {
  return (
    <div className="rounded-2xl border border-line bg-navy-900 p-3">
      <div className="text-[11px] uppercase tracking-widest text-muted">{role}</div>
      <div className="truncate font-bold" data-testid={role === "At bat" ? "batter" : "pitcher"}>{p?.full_name ?? "—"}</div>
      <div className="text-xs text-muted">{[p?.primary_position, hand].filter(Boolean).join(" · ")}</div>
      {line && <div className="mt-1 truncate text-[11px] text-muted/80">{line}</div>}
    </div>
  );
}

function StatusBar({ current, myPick, isFinal, isPre }: { current?: AtBatRow; myPick?: PredictionRow; isFinal: boolean; isPre: boolean }) {
  let text = "Waiting for the first batter…";
  let tone = "border-line bg-navy-900";
  if (isFinal) text = "Game over. Thanks for playing!";
  else if (isPre && !current) text = "Picks open when the leadoff batter is due up.";
  else if (current?.state === "OPEN") { text = `${current.batter?.full_name ?? "Batter"} is up. Make your call! Locks at first pitch.`; tone = "border-win/50 bg-win/10"; }
  else if (current?.state === "LOCKED") text = myPick ? `Locked: ${LABELS[myPick.outcome]} for +${myPick.points_if_correct}. At-bat in progress…` : "Locked: at-bat in progress. Catch the next one!";
  else if (current) text = "Next batter coming up…";
  return <div role="status" className={`rounded-2xl border p-3 text-sm font-semibold ${tone}`} data-testid="status">{text}</div>;
}

function ResultChip({ ab, pred }: { ab: AtBatRow; pred?: PredictionRow }) {
  if (!pred) return <span className="shrink-0 rounded-full bg-navy-700 px-2 py-0.5 text-[11px] text-muted">{ab.state === "VOIDED" ? "VOID" : "No pick"}</span>;
  const map: Record<string, [string, string]> = {
    won: [`+${pred.points_awarded}`, "bg-win text-ink"],
    lost: ["✗", "bg-loss/80 text-white"],
    void: ["VOID", "bg-navy-700 text-muted"],
    late: ["LATE", "bg-amber-400/30 text-amber-100"],
  };
  const [label, cls] = map[pred.status] ?? ["…", "bg-navy-700 text-muted"];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-black ${cls}`} data-testid={`chip-${pred.status}`}>{label}</span>;
}

function rate(n: number, d: number) {
  return d > 0 ? `${((n / d) * 100).toFixed(1)}%` : "–";
}

/** Batter and pitcher lines behind the odds. Plain counts, no photos or logos. */
function MatchupStats({ inputs }: { inputs?: SnapshotInputs | null }) {
  if (!inputs?.batter || !inputs.pitcher) return null;
  const rows: Array<[string, StatLine, StatLine]> = [
    [`Batter vs ${inputs.batter.vsHand}HP`, inputs.batter.season, inputs.batter.prevSeason],
    [`Pitcher vs ${inputs.pitcher.vsSide}HB`, inputs.pitcher.season, inputs.pitcher.prevSeason],
  ];
  return (
    <table className="mt-2 w-full text-right tabular-nums [&_td]:pl-2 [&_th]:pl-2" data-testid="matchup-stats">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider">
          <th className="py-1 font-medium" />
          <th className="font-medium">PA</th>
          <th className="font-medium">K%</th>
          <th className="font-medium">BB%</th>
          <th className="font-medium">Hit%</th>
          <th className="font-medium">HR%</th>
        </tr>
      </thead>
      <tbody>
        {rows.flatMap(([label, cur, prev]) =>
          [["this season", cur], ["last season", prev]].map(([when, l]) => {
            const s = l as StatLine;
            return (
              <tr key={`${label}-${when}`} className="border-t border-line/60">
                <td className="py-1 text-left !pl-0"><span className="block text-white">{label}</span><span className="block text-[10px]">{when as string}</span></td>
                <td>{s.pa}</td>
                <td>{rate(s.k, s.pa)}</td>
                <td>{rate(s.bb, s.pa)}</td>
                <td>{rate(s.h, s.pa)}</td>
                <td>{rate(s.hr, s.pa)}</td>
              </tr>
            );
          }),
        )}
      </tbody>
    </table>
  );
}
