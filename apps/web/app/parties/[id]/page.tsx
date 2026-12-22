import { PartyView } from "@/components/PartyView";
export const metadata = { title: "Watch party · Diamond Pitch" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PartyView id={id} />;
}
