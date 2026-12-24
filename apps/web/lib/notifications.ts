/** Where tapping a notification goes (kept in step with the worker's push links). */
export function notificationHref(type: string, data: Record<string, unknown>): string {
  if (typeof data.gameId === "string") return `/games/${data.gameId}`;
  if (type === "party_invite" && typeof data.code === "string") return `/parties/join/${data.code}`;
  if (type === "friend_request" || type === "friend_accepted") return "/friends";
  if (type === "friend_passed_you" || type === "competition_won") return "/leaderboards";
  return "/notifications";
}

export const NOTIFICATION_LABELS: Record<string, [string, string]> = {
  favorite_team_starting: ["Favorite team starting", "When your team's game goes live"],
  game_results: ["Game results", "Your recap when a game you played ends"],
  achievement: ["Achievements", "When you earn a badge"],
  challenge_complete: ["Daily challenges", "When you finish one of today's challenges"],
  account: ["Account notices", "Messages from Diamond Pitch moderators"],
  friend_passed_you: ["A friend passed you", "On the season leaderboard (at most once a day each)"],
  friend_request: ["Friend requests", ""],
  friend_accepted: ["Requests accepted", ""],
  party_invite: ["Watch party invites", ""],
  streak_milestone: ["Streak milestones", "5, 10, 20… correct in a row"],
  competition_won: ["Competition wins", "Daily, weekly and season titles"],
  scoring_correction: ["Scoring changes", "When an official scoring change re-grades a pick"],
};

export const OUTCOME_WORDS: Record<string, string> = {
  STRIKEOUT: "Strikeout", WALK: "Walk", IN_PLAY_OUT: "In-play out", HIT: "Hit", HOME_RUN: "Home run",
};
