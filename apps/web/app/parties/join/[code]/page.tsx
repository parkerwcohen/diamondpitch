import { PartyJoin } from "@/components/PartyJoin";
export const metadata = { title: "Join a watch party · Diamond Pitch" };
export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <PartyJoin code={decodeURIComponent(code)} />;
}
