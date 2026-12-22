import { ImageResponse } from "next/og";
import { CARD_SIZES, cardText, type Card, type CardSize } from "@/lib/cards";
import { serverSupabase } from "@/lib/server-supabase";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sizeParam = new URL(req.url).searchParams.get("size") ?? "x";
  const size: CardSize = sizeParam in CARD_SIZES ? (sizeParam as CardSize) : "x";
  if (!/^[a-z2-9]{10}$/.test(id)) return new Response("Not found", { status: 404 });
  const { data } = await serverSupabase().rpc("get_share_card", { p_id: id });
  if (!data?.ok) return new Response("Not found", { status: 404 });
  const t = cardText(data as Card);
  const [w, h] = CARD_SIZES[size];
  const tall = h > w;
  const scale = tall ? 1.35 : h < 800 ? 0.8 : 1;
  const win = (data as Card).kind === "call";
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between",
        background: "linear-gradient(160deg, #0b1a33 0%, #05080f 70%)", color: "white", padding: 80 * scale, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20 * scale }}>
          <div style={{ width: 34 * scale, height: 34 * scale, background: "white", borderRadius: 6, transform: "rotate(45deg)" }} />
          <div style={{ fontSize: 40 * scale, fontWeight: 800 }}>Diamond Pitch</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 * scale }}>
          <div style={{ fontSize: 36 * scale, color: "#94a3b8" }}>{t.kicker}</div>
          <div style={{ fontSize: (tall ? 118 : 130) * scale, fontWeight: 900, letterSpacing: -2, color: win ? "#4ade80" : "white", lineHeight: 1 }}>{t.headline}</div>
          {t.lines.map((l) => <div key={l} style={{ fontSize: 52 * scale, fontWeight: 700 }}>{l}</div>)}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 * scale, fontSize: 32 * scale, color: "#94a3b8" }}>
          <div style={{ display: "flex", fontWeight: 700, color: "white", fontSize: 40 * scale }}>{t.name}</div>
          <div style={{ display: "flex" }}>Free to play · Virtual points only</div>
        </div>
      </div>
    ),
    { width: w, height: h, headers: { "Cache-Control": "public, max-age=86400, immutable" } },
  );
}
