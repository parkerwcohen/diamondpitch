"use client";
import { ShareButton } from "./ShareButton";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { accuracy, MIN_ACCURACY_SAMPLE, MIN_OUTCOME_SAMPLE, normalizeStats, OUTCOMES, OUTCOME_LABELS, type PickStats } from "@dp/baseball";
import { ensureSession, supabase } from "@/lib/supabase";
import { isGuest } from "@/lib/auth";
import { AVATAR_COLORS, PROFILE_ERRORS, initials, usernameProblem } from "@/lib/profile";

interface ProfileRow {
  username: string | null;
  display_name: string | null;
  favorite_team_id: string | null;
  avatar_color: string;
  profile_visibility: "public" | "friends" | "private";
  show_on_leaderboards: boolean;
}
interface Summary {
  points: { total: number; today: number; week: number; season: number; gamesPlayed: number };
  stats: (Record<string, unknown> & { current_streak?: number }) | null;
}
interface Team { id: string; abbreviation: string; name: string }

const pct = (x: number | null) => (x === null ? null : `${Math.round(x * 1000) / 10}%`);

function toStats(raw: Summary["stats"]): PickStats {
  if (!raw) return normalizeStats(null);
  return normalizeStats({
    graded: raw.graded as number, correct: raw.correct as number, voids: raw.voids as number, lates: raw.lates as number,
    currentStreak: raw.current_streak as number, longestStreak: raw.longest_streak as number, byOutcome: raw.by_outcome as PickStats["byOutcome"],
  });
}

export function ProfileView() {
  const [guest, setGuest] = useState(true);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const uid = await ensureSession();
    const sb = supabase();
    const [{ data: u }, p, s, t] = await Promise.all([
      sb.auth.getUser(),
      sb.from("profiles").select("username, display_name, favorite_team_id, avatar_color, profile_visibility, show_on_leaderboards").eq("id", uid).single(),
      sb.rpc("my_summary"),
      sb.from("teams").select("id, abbreviation, name").eq("is_mlb_club", true).order("name"),
    ]);
    setGuest(isGuest(u.user));
    if (p.error || s.error) setError("Couldn't load your profile. Pull to refresh or try again.");
    setProfile(p.data as ProfileRow);
    setSummary(s.data as Summary);
    setTeams((t.data ?? []) as Team[]);
  }, []);

  useEffect(() => { load(); }, [load]);

  if (error) return <p className="text-red-200">{error}</p>;
  if (!profile || !summary) return <p className="text-muted">Loading…</p>;

  const stats = toStats(summary.stats);
  const acc = accuracy(stats.correct, stats.graded);
  const team = teams.find((t) => t.id === profile.favorite_team_id);
  const color = AVATAR_COLORS[profile.avatar_color] ?? AVATAR_COLORS.navy!;
  const name = profile.display_name ?? "Fan";

  return (
    <div className="space-y-4">
      {/* Identity */}
      <section className="flex items-center gap-3 rounded-2xl border border-line bg-navy-900 p-4">
        <span aria-hidden className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-lg font-black ring-1 ring-white/15" style={{ background: color }}>
          {initials(name)}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-extrabold" data-testid="profile-name">{name}</h1>
          <p className="truncate text-sm text-muted" data-testid="profile-username">
            {profile.username ? `@${profile.username}` : "No username yet"}{team ? ` · ${team.abbreviation} fan` : ""}
          </p>
        </div>
        <button onClick={() => setEditing((v) => !v)} className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold" aria-expanded={editing}>
          {editing ? "Close" : "Edit"}
        </button>
      </section>

      {guest && (
        <Link href="/account" className="block rounded-2xl border border-accent/40 bg-accent/10 p-3 text-sm" data-testid="save-progress">
          <span className="font-semibold text-white">You&apos;re a guest.</span> <span className="text-blue-100">Save your progress so it isn&apos;t lost if you clear this browser →</span>
        </Link>
      )}

      {editing && <EditProfile profile={profile} teams={teams} onSaved={() => { setEditing(false); load(); }} />}

      {/* Points (from the ledger) */}
      <section aria-label="Points" className="grid grid-cols-4 gap-2 text-center">
        {([["Today", summary.points.today], ["Week", summary.points.week], ["Season", summary.points.season], ["All time", summary.points.total]] as const).map(([label, v]) => (
          <div key={label} className="rounded-xl border border-line bg-navy-900 p-2">
            <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
            <div className="text-lg font-extrabold tabular-nums" data-testid={`points-${label.toLowerCase().replace(" ", "-")}`}>{v.toLocaleString("en-US")}</div>
          </div>
        ))}
      </section>

      {/* Record */}
      <section aria-label="Record" className="rounded-2xl border border-line bg-navy-900 p-4">
        <div className="grid grid-cols-3 gap-3 text-center">
          <Stat label="Accuracy" value={pct(acc) ?? "—"} testId="accuracy" />
          <Stat label="Streak" value={String(stats.currentStreak)} testId="streak" />
          <Stat label="Best streak" value={String(stats.longestStreak)} testId="longest-streak" />
        </div>
        <p className="mt-3 text-center text-xs text-muted" data-testid="record-line">
          {stats.correct} correct of {stats.graded} graded · {summary.points.gamesPlayed} {summary.points.gamesPlayed === 1 ? "game" : "games"}
          {stats.voids ? ` · ${stats.voids} void` : ""}
        </p>
        {acc === null && (
          <p className="mt-1 text-center text-xs text-muted" data-testid="accuracy-note">
            Not enough data yet: accuracy shows after {MIN_ACCURACY_SAMPLE} graded picks ({Math.max(0, MIN_ACCURACY_SAMPLE - stats.graded)} to go).
          </p>
        )}
        {(summary.points.season !== 0 || stats.longestStreak >= 3) && (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {summary.points.season !== 0 && <ShareButton kind="season" label="Share season rank" />}
            {stats.longestStreak >= 3 && <ShareButton kind="streak" label="Share streak" />}
          </div>
        )}
      </section>

      {/* By outcome */}
      <section aria-label="Accuracy by outcome" className="rounded-2xl border border-line bg-navy-900 p-4">
        <h2 className="mb-2 text-sm font-semibold">By outcome</h2>
        <ul className="divide-y divide-line/60 text-sm">
          {OUTCOMES.map((o) => {
            const r = stats.byOutcome[o];
            const a = accuracy(r.correct, r.picks, MIN_OUTCOME_SAMPLE);
            return (
              <li key={o} className="flex items-center justify-between py-2">
                <span>{OUTCOME_LABELS[o]}</span>
                <span className="tabular-nums text-muted">
                  {r.correct}/{r.picks}{" "}
                  <span className="text-white">{a === null ? (r.picks ? "· not enough data" : "") : `· ${pct(a)}`}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <nav className="grid grid-cols-2 gap-2">
        <Link href="/friends" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">Friends</Link>
        <Link href="/leaderboards" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">Leaderboards</Link>
        <Link href="/history" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">Pick history</Link>
        <Link href="/profile/stats" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">Stats &amp; charts</Link>
        <Link href="/achievements" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">Achievements</Link>
        <Link href="/settings" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">Settings</Link>
        <Link href="/account" className="flex min-h-12 items-center justify-center rounded-xl border border-line font-semibold">{guest ? "Save / sign in" : "Account"}</Link>
      </nav>
    </div>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="text-2xl font-extrabold tabular-nums" data-testid={testId}>{value}</div>
    </div>
  );
}

function EditProfile({ profile, teams, onSaved }: { profile: ProfileRow; teams: Team[]; onSaved: () => void }) {
  const [username, setUsername] = useState(profile.username ?? "");
  const [displayName, setDisplayName] = useState(profile.display_name ?? "");
  const [team, setTeam] = useState(profile.favorite_team_id ?? "");
  const [color, setColor] = useState(profile.avatar_color);
  const [visibility, setVisibility] = useState(profile.profile_visibility);
  const [leaderboards, setLeaderboards] = useState(profile.show_on_leaderboards);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const field = "min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3 text-base text-white focus:border-accent focus:outline-none";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const u = username.trim().toLowerCase();
    if (u && u !== profile.username) {
      const problem = usernameProblem(u);
      if (problem) return setMsg(problem);
    }
    setBusy(true);
    const { data, error } = await supabase().rpc("update_profile", {
      p_username: u && u !== profile.username ? u : null,
      p_display_name: displayName.trim() && displayName.trim() !== profile.display_name ? displayName : null,
      p_favorite_team_id: team || null,
      p_clear_favorite_team: !team && Boolean(profile.favorite_team_id),
      p_avatar_color: color,
      p_profile_visibility: visibility,
      p_show_on_leaderboards: leaderboards,
    });
    setBusy(false);
    const r = data as { ok: boolean; reason?: string } | null;
    if (error || !r?.ok) return setMsg(PROFILE_ERRORS[r?.reason ?? ""] ?? "Couldn't save. Please try again.");
    onSaved();
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-line bg-navy-900 p-4" aria-label="Edit profile">
      {msg && <p role="alert" className="rounded-lg bg-loss/15 p-2 text-sm text-red-100" data-testid="profile-error">{msg}</p>}
      <label className="block text-sm font-medium">Username
        <input className={`${field} mt-1`} value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoCorrect="off"
          placeholder="3–20 letters, numbers or _" name="username" maxLength={20} />
      </label>
      <label className="block text-sm font-medium">Display name
        <input className={`${field} mt-1`} value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={30} name="display_name" />
      </label>
      <label className="block text-sm font-medium">Favorite team
        <select className={`${field} mt-1`} value={team} onChange={(e) => setTeam(e.target.value)} name="favorite_team">
          <option value="">None</option>
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <fieldset>
        <legend className="text-sm font-medium">Badge color</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {Object.entries(AVATAR_COLORS).map(([key, hex]) => (
            <button type="button" key={key} onClick={() => setColor(key)} aria-label={key} aria-pressed={color === key}
              className={`h-11 w-11 rounded-full ring-2 ${color === key ? "ring-white" : "ring-transparent"}`} style={{ background: hex }} />
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Who can see my stats</legend>
        {([["public", "Everyone"], ["friends", "Friends only (friends arrive in a later update)"], ["private", "Only me"]] as const).map(([v, label]) => (
          <label key={v} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name="visibility" checked={visibility === v} onChange={() => setVisibility(v)} className="h-5 w-5" /> {label}
          </label>
        ))}
      </fieldset>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={leaderboards} onChange={(e) => setLeaderboards(e.target.checked)} className="h-5 w-5" name="leaderboards" />
        Show me on leaderboards
      </label>
      <button className="min-h-12 w-full rounded-xl bg-white font-bold text-ink disabled:opacity-50" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
    </form>
  );
}
