import { LeagueJoin } from "@/components/LeagueJoin";

export const metadata = { title: "Join a league · Diamond Pitch" };
export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <LeagueJoin code={decodeURIComponent(code)} />;
}
