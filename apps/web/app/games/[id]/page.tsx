import { notFound } from "next/navigation";
import { GameCenter } from "@/components/GameCenter";

export default async function GamePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  return <GameCenter gameId={id} />;
}
