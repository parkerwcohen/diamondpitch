"use client";
import { ensureSession, supabase } from "./supabase";

export type Result<T = Record<string, unknown>> = { ok: boolean; reason?: string } & T;

/** Call a server function as the signed-in fan. Network errors come back as { ok: false }. */
export async function call<T = Record<string, unknown>>(fn: string, args: Record<string, unknown> = {}): Promise<Result<T>> {
  await ensureSession();
  const { data, error } = await supabase().rpc(fn, args);
  if (error || !data) return { ok: false, reason: "network" } as Result<T>;
  return data as Result<T>;
}

export const SOCIAL_ERRORS: Record<string, string> = {
  filter_invalid: "That filter isn't valid.",
  private: "This fan's profile is private.",
  not_found: "We couldn't find that fan or league.",
  self: "That's you!",
  rate_limited: "Slow down a little and try again in a bit.",
  too_many_pending: "You have a lot of open requests. Wait for some answers first.",
  friends_only: "Head-to-head is for friends.",
  reason_invalid: "Pick a reason.",
  details_too_long: "Keep it under 500 characters.",
  name_invalid: "League names are 3–40 characters.",
  description_invalid: "Descriptions are up to 200 characters.",
  inappropriate: "Let's keep it friendly. Try different wording.",
  color_invalid: "Pick one of the colors.",
  too_many_leagues: "You can own up to 10 leagues.",
  league_full: "That league is full.",
  owner_must_transfer: "Make someone else the owner before you leave.",
  forbidden: "Only the league owner or an admin can do that.",
  not_member: "You're not in this league.",
  role_invalid: "Pick a role.",
  network: "Couldn't reach the server. Check your connection and try again.",
  game_over: "That game is over. Start a party for an upcoming or live game.",
  game_not_found: "We couldn't find that game.",
  too_many_parties: "You're hosting 5 parties already. End one first.",
  party_full: "That watch party is full.",
  party_ended: "This watch party has ended.",
  removed: "The host removed you from this party.",
  host_must_end: "You're the host. End the party instead.",
  chat_off: "The host has turned chat off for now.",
  muted: "The host muted you for a few minutes.",
  links_not_allowed: "Links aren't allowed in chat.",
  too_long: "Keep it under 280 characters.",
  empty: "Type a message first.",
  duplicate: "You just said that.",
  nothing_to_share: "Nothing to share here yet.",
  emoji_invalid: "Pick one of the reactions.",
};
export const errorText = (reason?: string) => SOCIAL_ERRORS[reason ?? ""] ?? "Something went wrong. Please try again.";

export type Period = "day" | "week" | "month" | "season";
export const PERIODS: Array<[Period, string]> = [["day", "Today"], ["week", "Week"], ["month", "Month"], ["season", "Season"]];

export interface BoardRow {
  rank: number; username: string | null; displayName: string; avatarColor: string; points: number;
  graded: number; correct: number; accuracy: number | null; streak: number; movement: number | null; isSelf: boolean;
}
export interface Board { rows: BoardRow[]; me: BoardRow | null; total: number; periodStart: string; periodEnd: string }
