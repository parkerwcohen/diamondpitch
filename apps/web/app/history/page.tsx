import Link from "next/link";
import { HistoryList } from "@/components/HistoryList";

export const metadata = { title: "Pick history · Diamond Pitch" };

export default function HistoryPage() {
  return (
    <div className="space-y-3">
      <Link href="/profile" className="inline-flex min-h-11 items-center text-sm text-muted">‹ Profile</Link>
      <h1 className="text-2xl font-extrabold">Pick history</h1>
      <HistoryList />
    </div>
  );
}
