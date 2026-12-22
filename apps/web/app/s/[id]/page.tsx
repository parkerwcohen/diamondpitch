import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { cardText, type Card } from "@/lib/cards";
import { serverSupabase } from "@/lib/server-supabase";

async function load(id: string) {
  if (!/^[a-z2-9]{10}$/.test(id)) return null;
  const { data } = await serverSupabase().rpc("get_share_card", { p_id: id });
  return data?.ok ? (data as Card) : null;
}
async function origin() {
  const h = await headers();
  return process.env.NEXT_PUBLIC_SITE_URL ?? `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const card = await load(id);
  if (!card) return { title: "Diamond Pitch" };
  const t = cardText(card);
  const image = `${await origin()}/api/card/${id}?size=x`;
  const title = `${t.name}: ${t.headline}`;
  return { title, description: `${t.kicker}. ${t.lines.join(" · ")}`, openGraph: { title, images: [{ url: image, width: 1200, height: 675 }] },
    twitter: { card: "summary_large_image", title, images: [image] } };
}

export default async function SharePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const card = await load(id);
  if (!card) return <p className="rounded-2xl border border-line bg-navy-900 p-6 text-center">This card isn't available.</p>;
  return (
    <div className="space-y-4 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/card/${id}?size=square`} alt={`${cardText(card).headline} ${cardText(card).lines.join(", ")}`} className="w-full rounded-2xl border border-line" data-testid="card-image" />
      <Link href="/" className="flex min-h-12 items-center justify-center rounded-xl bg-white font-bold text-ink">Call the next at-bat</Link>
      <p className="text-[11px] text-muted">Diamond Pitch is free to play. Virtual points only.</p>
    </div>
  );
}
