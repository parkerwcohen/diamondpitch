/** Mirrors the server's rules in public.update_profile so fans get instant feedback. The server decides. */
export const AVATAR_COLORS: Record<string, string> = {
  navy: "#1d2b4a", red: "#b91c1c", blue: "#1d4ed8", green: "#15803d",
  gold: "#a16207", purple: "#6d28d9", orange: "#c2410c", gray: "#4b5563",
};

export const PROFILE_ERRORS: Record<string, string> = {
  username_invalid: "Usernames are 3–20 characters: letters, numbers and underscores.",
  username_reserved: "That username is reserved. Try another.",
  username_taken: "That username is taken. Try another.",
  inappropriate: "Let's keep names friendly. Try something else.",
  display_name_invalid: "Display names are 1–30 characters.",
  team_unknown: "Pick a team from the list.",
  color_invalid: "Pick one of the badge colors.",
  visibility_invalid: "Pick who can see your stats.",
  rate_limited: "Too many changes. Wait a minute and try again.",
  not_authenticated: "Signing you in… try again.",
  account_deleted: "This account was deleted.",
};

export function usernameProblem(u: string): string | null {
  if (!/^[a-z0-9_]{3,20}$/.test(u)) return PROFILE_ERRORS.username_invalid!;
  return null;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0]![0]! + parts[parts.length - 1]![0]! : (parts[0] ?? "?").slice(0, 2);
  return s.toUpperCase();
}
