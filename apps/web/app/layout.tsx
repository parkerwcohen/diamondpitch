import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Diamond Pitch",
  description: "Call every at-bat. Free to play. Virtual points only.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
  appleWebApp: { capable: true, title: "Diamond Pitch", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#05080f", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-ink font-sans text-white antialiased">
        <header className="sticky top-0 z-20 border-b border-line/60 bg-ink/90 backdrop-blur">
          <div className="mx-auto flex max-w-xl items-center justify-between px-4 py-3">
            <Link href="/" className="flex items-center gap-2 font-extrabold tracking-tight">
              <span aria-hidden className="inline-block h-4 w-4 rotate-45 rounded-[3px] bg-white" />
              Diamond Pitch
            </Link>
            <span className="rounded-full border border-line px-2.5 py-1 text-[11px] text-muted">Free to play · No real money</span>
          </div>
        </header>
        <main className="mx-auto max-w-xl px-4 pb-28 pt-4">{children}</main>
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 border-t border-line/60 bg-ink/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
          <div className="mx-auto grid max-w-xl grid-cols-3">
            <Link href="/" className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted hover:text-white">
              <span aria-hidden className="text-lg">▦</span>Schedule
            </Link>
            <Link href="/?view=live" className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted hover:text-white">
              <span aria-hidden className="text-lg text-live">●</span>Live
            </Link>
            <Link href="/profile" className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted hover:text-white">
              <span aria-hidden className="text-lg">◉</span>Profile
            </Link>
          </div>
        </nav>
      </body>
    </html>
  );
}
