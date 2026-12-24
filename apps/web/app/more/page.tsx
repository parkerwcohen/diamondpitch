import Link from "next/link";
import { AdminLink } from "@/components/AdminLink";

export const metadata = { title: "More · Diamond Pitch" };

const LINKS: Array<[string, string, string]> = [
  ["/profile", "◉", "My profile"],
  ["/friends", "👥", "Friends & activity"],
  ["/parties", "📺", "Watch parties"],
  ["/notifications", "🔔", "Notifications"],
  ["/settings", "⚙", "Settings"],
  ["/history", "☰", "Pick history"],
  ["/profile/stats", "📈", "Your stats"],
  ["/achievements", "🏅", "Achievements"],
  ["/", "▦", "Schedule"],
  ["/account", "👤", "Account & sign in"],
];

export default function MorePage() {
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-extrabold">More</h1>
      <ul className="divide-y divide-line/60 overflow-hidden rounded-2xl border border-line bg-navy-900">
        {LINKS.map(([href, icon, label]) => (
          <li key={href + label}>
            <Link href={href} className="flex min-h-14 items-center gap-3 px-4 font-semibold">
              <span aria-hidden className="w-6 text-center text-lg">{icon}</span>{label}<span aria-hidden className="ml-auto text-muted">›</span>
            </Link>
          </li>
        ))}
      </ul>
      <AdminLink />
      <p className="text-center text-[11px] text-muted">Diamond Pitch is free to play. Virtual points only. No real money, ever.</p>
    </div>
  );
}
