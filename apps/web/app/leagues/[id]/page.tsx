import { LeagueView } from "@/components/LeagueView";

export const metadata = { title: "League · Diamond Pitch" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LeagueView id={id} />;
}
