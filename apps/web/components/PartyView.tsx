"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { OUTCOME_WORDS } from "@/lib/notifications";
import { call, errorText } from "@/lib/social";
import { supabase } from "@/lib/supabase";
import { Avatar } from "./Avatar";
import { Reactions, type ReactionSummary } from "./Reactions";
import { Segmented } from "./Segmented";

interface Member { username: string | null; displayName: string; avatarColor: string; role: "host" | "member"; muted: boolean; isSelf: boolean }
interface Party { id: string; gameId: string; name: string; inviteCode: string; chatEnabled: boolean; ended: boolean; myRole: "host" | "member"; mutedUntil: string | null; members: Member[] }
interface Msg { id: string; kind: "chat" | "system"; body: string; createdAt: string; isSelf: boolean; author: { username: string | null; displayName: string; avatarColor: string } | null; reactions: ReactionSummary }
interface Pick { displayName: string; avatarColor: string; isSelf: boolean; picked: boolean; outcome: string | null; status: string | null }
interface AbPicks { atBat: { id: string; index: number; state: string; outcome: string | null; batter: string | null } | null; revealed: boolean; picks: Pick[] }
interface Picks extends AbPicks { last: AbPicks | null }
interface BoardRow { rank: number; displayName: string; avatarColor: string; username: string | null; points: number; correct: number; graded: number; streak: number; isSelf: boolean }
type Tab = "chat" | "picks" | "board" | "people";

const btn = "min-h-11 rounded-lg border border-line px-3 text-sm font-semibold";

export function PartyView({ id }: { id: string }) {
  const router = useRouter();
  const [party, setParty] = useState<Party | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("chat");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [picks, setPicks] = useState<Picks | null>(null);
  const [board, setBoard] = useState<BoardRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadParty = useCallback(async () => {
    const r = await call<Party>("get_watch_party", { p_party: id });
    if (!r.ok) return setMissing(r.reason === "not_member" ? "You're not in this party." : errorText(r.reason));
    setParty(r);
  }, [id]);
  const loadMessages = useCallback(async () => {
    const r = await call<{ messages: Msg[] }>("get_party_messages", { p_party: id, p_before: null, p_limit: 100 });
    if (r.ok) setMessages(r.messages);
  }, [id]);
  const loadGame = useCallback(async () => {
    const [p, b] = await Promise.all([call<Picks>("party_picks", { p_party: id }), call<{ rows: BoardRow[] }>("party_board", { p_party: id })]);
    if (p.ok) setPicks(p);
    if (b.ok) setBoard(b.rows);
  }, [id]);

  useEffect(() => { loadParty(); loadMessages(); loadGame(); }, [loadParty, loadMessages, loadGame]);

  // Live: new/deleted messages, party changes (chat toggled, ended), and every at-bat change in the game.
  useEffect(() => {
    if (!party?.gameId) return;
    const sb = supabase();
    let t: ReturnType<typeof setTimeout> | null = null;
    const soon = (fn: () => void) => { if (t) clearTimeout(t); t = setTimeout(fn, 250); };
    const ch = sb.channel(`party-${id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "party_messages", filter: `party_id=eq.${id}` }, () => soon(() => { loadMessages(); loadParty(); })) // joins/leaves/mutes post a system message
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "watch_parties", filter: `id=eq.${id}` }, () => loadParty())
      .on("postgres_changes", { event: "*", schema: "public", table: "at_bats", filter: `game_id=eq.${party.gameId}` }, () => loadGame())
      .subscribe();
    // Other fans' picks aren't broadcast (they're private until lock), so refresh the "who has picked" list while an at-bat is open.
    const poll = setInterval(() => { if (document.visibilityState === "visible") { loadGame(); loadMessages(); loadParty(); } }, 5000);
    return () => { sb.removeChannel(ch); clearInterval(poll); if (t) clearTimeout(t); };
  }, [id, party?.gameId, loadMessages, loadParty, loadGame]);

  if (missing) return (
    <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center">
      <p className="font-semibold" data-testid="party-missing">{missing}</p>
      <Link href="/parties" className="mt-2 inline-block text-accent underline">Watch parties</Link>
    </div>
  );
  if (!party) return <p className="text-muted">Loading…</p>;
  const isHost = party.myRole === "host";

  async function share() {
    const link = `${window.location.origin}/parties/join/${party!.inviteCode}`;
    const text = `Join my Diamond Pitch watch party "${party!.name}". Code ${party!.inviteCode}`;
    if (navigator.share) { try { await navigator.share({ title: party!.name, text, url: link }); return; } catch { /* fall back */ } }
    await navigator.clipboard?.writeText(`${text} ${link}`).catch(() => {});
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  }
  async function host(action: string, username?: string, minutes?: number, done?: string) {
    const r = await call("party_host_action", { p_party: id, p_action: action, p_username: username ?? null, p_minutes: minutes ?? null });
    setMsg(r.ok ? done ?? null : errorText(r.reason));
    await loadParty(); await loadMessages();
  }

  return (
    <div className="flex flex-col gap-3">
      <Link href="/parties" className="inline-flex min-h-11 items-center text-sm text-muted">‹ Watch parties</Link>
      <section className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-extrabold" data-testid="party-name">{party.name}</h1>
          <p className="text-xs text-muted">{party.members.length} {party.members.length === 1 ? "fan" : "fans"}{party.ended ? " · ended" : ""}{isHost ? " · you're the host" : ""}</p>
        </div>
        <Link href={`/games/${party.gameId}`} className="min-h-11 shrink-0 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-ink" data-testid="to-game">{party.ended ? "Game" : "Make picks"}</Link>
      </section>
      {!party.ended && (
        <section aria-label="Invite" className="flex items-center gap-2 rounded-2xl border border-line bg-navy-900 p-3">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] uppercase tracking-wider text-muted">Party code</div>
            <div className="font-mono text-xl font-extrabold tracking-[0.2em]" data-testid="party-code">{party.inviteCode}</div>
          </div>
          <button className="min-h-12 rounded-xl border border-line px-4 font-bold" onClick={share}>{copied ? "Copied!" : "Invite"}</button>
        </section>
      )}
      {msg && <p role="status" data-testid="party-message" className="rounded-xl border border-line bg-navy-900 p-3 text-sm">{msg}</p>}

      <Segmented label="Party section" value={tab} onChange={setTab} options={[["chat", "Chat"], ["picks", "Picks"], ["board", "Board"], ["people", "People"]]} />

      {tab === "chat" && <Chat party={party} messages={messages} onChanged={loadMessages} setMsg={setMsg} />}
      {tab === "picks" && <PicksPanel picks={picks} />}
      {tab === "board" && <PartyBoard rows={board} />}
      {tab === "people" && (
        <div className="space-y-3">
          {isHost && !party.ended && <InviteFriends partyId={id} setMsg={setMsg} />}
          <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-navy-900" data-testid="party-members">
            {party.members.map((m) => (
              <li key={`${m.username}-${m.displayName}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <Avatar name={m.displayName} color={m.avatarColor} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{m.displayName}{m.isSelf && <span className="ml-1 text-xs text-accent">(you)</span>}</span>
                  <span className="block text-xs text-muted">{m.role === "host" ? "Host" : "Fan"}{m.muted ? " · muted" : ""}</span>
                </span>
                {isHost && !m.isSelf && m.username && !party.ended && (
                  <>
                    {m.muted
                      ? <button className={btn} onClick={() => host("unmute", m.username!, undefined, `${m.displayName} can chat again.`)}>Unmute</button>
                      : <button className={btn} onClick={() => host("mute", m.username!, 10, `${m.displayName} is muted for 10 minutes.`)}>Mute 10m</button>}
                    <button className={`${btn} text-red-200`} onClick={() => confirm(`Remove ${m.displayName}? They can't rejoin this party.`) && host("remove", m.username!, undefined, `${m.displayName} was removed.`)}>Remove</button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {isHost && !party.ended && (
            <div className="grid grid-cols-2 gap-2">
              <button className={btn} onClick={() => host(party.chatEnabled ? "chat_off" : "chat_on")}>{party.chatEnabled ? "Turn chat off" : "Turn chat on"}</button>
              <button className={btn} onClick={() => confirm("Make a new code? The old code and link stop working.") && host("rotate_code", undefined, undefined, "New party code ready.")}>New code</button>
              <button className={`${btn} col-span-2 text-red-200`} onClick={() => confirm("End the party for everyone?") && host("end", undefined, undefined, "Party ended.")}>End party</button>
            </div>
          )}
          {!isHost && (
            <button className={`${btn} w-full text-red-200`} onClick={async () => {
              if (!confirm("Leave this party?")) return;
              const r = await call("leave_watch_party", { p_party: id });
              if (r.ok) router.push("/parties"); else setMsg(errorText(r.reason));
            }}>Leave party</button>
          )}
        </div>
      )}
    </div>
  );
}

function Chat({ party, messages, onChanged, setMsg }: { party: Party; messages: Msg[]; onChanged: () => Promise<void>; setMsg: (m: string | null) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [reporting, setReporting] = useState<Msg | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const last = messages.at(-1)?.id;
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [last]);

  const canChat = !party.ended && (party.chatEnabled || party.myRole === "host") && !party.mutedUntil;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    const r = await call("send_party_message", { p_party: party.id, p_body: text });
    setBusy(false);
    if (!r.ok) return setMsg(errorText(r.reason));
    setMsg(null); setText(""); await onChanged();
  }
  return (
    <section aria-label="Chat" className="flex flex-col gap-2">
      <ol className="flex max-h-[55dvh] min-h-48 flex-col gap-2 overflow-y-auto overscroll-contain rounded-2xl border border-line bg-navy-950 p-3" data-testid="chat" aria-live="polite">
        {messages.map((m) => m.kind === "system" ? (
          <li key={m.id} className="text-center text-xs text-muted" data-kind="system">{m.body}</li>
        ) : (
          <li key={m.id} className={`flex max-w-[85%] gap-2 ${m.isSelf ? "flex-row-reverse self-end" : ""}`} data-testid="chat-message">
            {!m.isSelf && m.author && <Avatar name={m.author.displayName} color={m.author.avatarColor} size="sm" />}
            <div className={m.isSelf ? "text-right" : ""}>
              {!m.isSelf && <div className="text-[11px] text-muted">{m.author?.displayName}</div>}
              <button type="button" onClick={() => setActive(active === m.id ? null : m.id)} aria-expanded={active === m.id}
                className={`rounded-2xl px-3 py-2 text-left text-[15px] ${m.isSelf ? "bg-white text-ink" : "bg-navy-800"}`}>{m.body}</button>
              <Reactions target="message" id={m.id} initial={m.reactions} picker={active === m.id} key={`${m.id}-${active === m.id}-${JSON.stringify(m.reactions.counts)}`} />
              {active === m.id && (
                <div className="mt-1 flex gap-2 text-xs">
                  {(m.isSelf || party.myRole === "host") && (
                    <button className="min-h-9 underline" onClick={async () => { const r = await call("delete_party_message", { p_message: m.id }); if (!r.ok) setMsg(errorText(r.reason)); setActive(null); await onChanged(); }}>Delete</button>
                  )}
                  {!m.isSelf && <button className="min-h-9 underline" onClick={() => { setReporting(m); setActive(null); }}>Report</button>}
                </div>
              )}
            </div>
          </li>
        ))}
        <div ref={bottom} />
      </ol>
      {reporting && <ReportMessage m={reporting} onDone={(t) => { setReporting(null); if (t) setMsg(t); }} />}
      {canChat ? (
        <form onSubmit={send} className="flex gap-2">
          <label htmlFor="chat-input" className="sr-only">Message</label>
          <input id="chat-input" value={text} onChange={(e) => setText(e.target.value)} maxLength={280} placeholder="Say something nice…" autoComplete="off"
            className="min-h-12 flex-1 rounded-xl border border-line bg-navy-950 px-3 text-base" />
          <button className="min-h-12 rounded-xl bg-white px-4 font-bold text-ink disabled:opacity-50" disabled={busy || !text.trim()}>Send</button>
        </form>
      ) : (
        <p className="text-center text-sm text-muted" data-testid="chat-closed">
          {party.ended ? "This party has ended." : party.mutedUntil ? "The host muted you for a few minutes." : "The host has turned chat off."}
        </p>
      )}
    </section>
  );
}

function ReportMessage({ m, onDone }: { m: Msg; onDone: (text: string | null) => void }) {
  const [reason, setReason] = useState("harassment");
  return (
    <form className="space-y-2 rounded-2xl border border-line bg-navy-900 p-3" aria-label="Report message"
      onSubmit={async (e) => { e.preventDefault(); const r = await call("report_message", { p_message: m.id, p_reason: reason, p_details: null }); onDone(r.ok ? "Thanks. We'll review it." : errorText(r.reason)); }}>
      <p className="text-sm">Report &ldquo;{m.body}&rdquo;</p>
      <select value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-11 w-full rounded-lg border border-line bg-navy-950 px-2" aria-label="Reason">
        <option value="harassment">Harassment or hate</option><option value="spam">Spam</option><option value="cheating">Cheating</option><option value="other">Something else</option>
      </select>
      <div className="flex gap-2">
        <button className="min-h-11 flex-1 rounded-lg bg-white font-bold text-ink">Send report</button>
        <button type="button" className={`${btn} flex-1`} onClick={() => onDone(null)}>Cancel</button>
      </div>
    </form>
  );
}

function PicksPanel({ picks }: { picks: Picks | null }) {
  if (!picks?.atBat && !picks?.last) return <p className="rounded-2xl border border-line bg-navy-900 p-4 text-center text-sm text-muted">Picks show up here once the first at-bat opens.</p>;
  return (
    <div className="space-y-3">
      {picks.atBat && <AtBatPicks label="Now" p={picks} testId="party-picks" />}
      {picks.last && <AtBatPicks label="Last at-bat" p={picks.last} testId="party-last" />}
    </div>
  );
}

function AtBatPicks({ label, p, testId }: { label: string; p: AbPicks; testId: string }) {
  const n = p.picks.filter((x) => x.picked).length;
  const right = p.picks.filter((x) => x.status === "won").length;
  return (
    <section aria-label={label} className="space-y-1" data-testid={testId}>
      <p className="text-sm" data-testid={`${testId}-heading`}>
        <span className="text-[11px] uppercase tracking-widest text-muted">{label}</span>{" "}
        <span className="font-semibold">{p.atBat?.batter ?? "At-bat"}</span>{" · "}
        {p.atBat?.state === "SETTLED" ? `${OUTCOME_WORDS[p.atBat.outcome ?? ""] ?? "Done"}: ${right} of ${n} called it`
          : p.atBat?.state === "VOIDED" ? "Void: no points either way"
          : p.revealed ? "Locked: picks revealed" : `${n} of ${p.picks.length} picked. Revealed at the first pitch.`}
      </p>
      <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-navy-900">
        {p.picks.map((x) => (
          <li key={x.displayName} className="flex items-center gap-2 px-3 py-2" data-testid="pick-row">
            <Avatar name={x.displayName} color={x.avatarColor} size="sm" />
            <span className="min-w-0 flex-1 truncate font-medium">{x.displayName}{x.isSelf && <span className="ml-1 text-xs text-accent">(you)</span>}</span>
            <span className={`text-sm font-semibold ${x.status === "won" ? "text-green-300" : x.status === "lost" ? "text-muted line-through" : ""}`} data-testid="pick-cell">
              {x.status === "won" && "✓ "}{x.outcome ? OUTCOME_WORDS[x.outcome] : x.picked ? "Picked 🤫" : "—"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PartyBoard({ rows }: { rows: BoardRow[] }) {
  return (
    <ol className="divide-y divide-line/60 rounded-2xl border border-line bg-navy-900" data-testid="party-board">
      {rows.map((r) => (
        <li key={`${r.displayName}-${r.rank}`} className="flex items-center gap-2 px-3 py-2" data-self={r.isSelf ? "" : undefined}>
          <span className="w-6 text-center font-black tabular-nums">{r.rank}</span>
          <Avatar name={r.displayName} color={r.avatarColor} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{r.displayName}{r.isSelf && <span className="ml-1 text-xs text-accent">(you)</span>}</span>
            <span className="block text-xs text-muted">{r.correct}/{r.graded} correct</span>
          </span>
          {r.streak >= 3 && <span className="rounded-full bg-orange-500/20 px-2 py-0.5 text-xs font-bold text-orange-200" data-testid="streak-badge">🔥 {r.streak}</span>}
          <span className="w-14 text-right text-lg font-black tabular-nums">{r.points}</span>
        </li>
      ))}
    </ol>
  );
}

function InviteFriends({ partyId, setMsg }: { partyId: string; setMsg: (m: string | null) => void }) {
  const [friends, setFriends] = useState<Array<{ username: string; displayName: string }> | null>(null);
  const [sent, setSent] = useState<Set<string>>(new Set());
  useEffect(() => { call<{ friends: Array<{ username: string; displayName: string }> }>("list_friends").then((r) => setFriends(r.ok ? r.friends : [])); }, []);
  if (!friends?.length) return null;
  return (
    <details className="rounded-2xl border border-line bg-navy-900 p-3">
      <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Invite friends</summary>
      <ul className="mt-1 divide-y divide-line/60">
        {friends.map((f) => (
          <li key={f.username} className="flex items-center justify-between py-2">
            <span className="truncate">{f.displayName}</span>
            <button className={btn} disabled={sent.has(f.username)} onClick={async () => {
              const r = await call("invite_to_party", { p_party: partyId, p_username: f.username });
              if (r.ok) setSent(new Set(sent).add(f.username)); else setMsg(errorText(r.reason));
            }}>{sent.has(f.username) ? "Invited" : "Invite"}</button>
          </li>
        ))}
      </ul>
    </details>
  );
}
