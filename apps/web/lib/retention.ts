export const AWARD_LABELS: Record<string, [string, string]> = {
  game_champion: ["🏆", "Game Champion"],
  highest_accuracy: ["🎯", "Highest Accuracy"],
  hr_hunter: ["💥", "Home Run Hunter"],
  longest_streak: ["🔥", "Longest Streak"],
  biggest_comeback: ["👑", "Biggest Comeback"],
  first_to_100: ["💯", "First to 100"],
  perfect_inning: ["💎", "Perfect Inning"],
};
export interface Achievement { code: string; name: string; description: string; icon: string; earnedAt: string | null }
export interface Challenge { code: string; title: string; target: number; progress: number; done: boolean }
