import { FanProfile } from "@/components/FanProfile";

export const metadata = { title: "Fan · Diamond Pitch" };
export default async function Page({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  return <FanProfile username={decodeURIComponent(username)} />;
}
