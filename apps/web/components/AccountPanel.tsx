"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { ensureSession, supabase } from "@/lib/supabase";
import {
  OAUTH_PROVIDERS, confirmSignIn, confirmUpgrade, continueWith, friendlyAuthError, isGuest,
  sendSignInCode, sendUpgradeCode, signOut, validEmail,
} from "@/lib/auth";

type Flow = "save" | "signin";
type Step = "email" | "code";

const input = "min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3 text-base text-white placeholder:text-muted/60 focus:border-accent focus:outline-none";
const primary = "min-h-12 w-full rounded-xl bg-white px-4 font-bold text-ink disabled:opacity-50";
const secondary = "min-h-12 w-full rounded-xl border border-line px-4 font-semibold text-white disabled:opacity-50";

export function AccountPanel() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [flow, setFlow] = useState<Flow>("save");
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState("");

  useEffect(() => {
    const sb = supabase();
    ensureSession().then(() => sb.auth.getUser()).then(({ data }) => { setUser(data.user); setLoading(false); });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => setUser(session?.user ?? null));
    return () => sub.subscription.unsubscribe();
  }, []);

  const reset = (f: Flow) => { setFlow(f); setStep("email"); setCode(""); setMessage(null); };

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    if (!validEmail(email)) return setMessage({ kind: "error", text: "Enter a valid email address." });
    setBusy(true);
    setMessage(null);
    const { error } = flow === "save" ? await sendUpgradeCode(email) : await sendSignInCode(email);
    setBusy(false);
    if (error) return setMessage({ kind: "error", text: friendlyAuthError(error) });
    setStep("code");
    setMessage({ kind: "ok", text: `We sent a 6-digit code to ${email.trim()}.` });
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) return setMessage({ kind: "error", text: "The code is 6 digits." });
    setBusy(true);
    const { data, error } = flow === "save" ? await confirmUpgrade(email, code) : await confirmSignIn(email, code);
    setBusy(false);
    if (error || !data.user) return setMessage({ kind: "error", text: friendlyAuthError(error) });
    setUser(data.user);
    setStep("email");
    setCode("");
    setMessage({ kind: "ok", text: flow === "save" ? "Saved! Your picks and points now follow you to any device." : "Signed in." });
  }

  async function oauth(provider: "google" | "apple") {
    const { error } = await continueWith(provider, isGuest(user));
    if (error) setMessage({ kind: "error", text: friendlyAuthError(error) });
  }

  async function doSignOut() {
    await signOut();
    await ensureSession(); // keep playing as a fresh guest
    const { data } = await supabase().auth.getUser();
    setUser(data.user);
    reset("save");
    setMessage({ kind: "ok", text: "Signed out. You're playing as a guest on this device." });
  }

  async function deleteAccount() {
    const { data } = await supabase().auth.getSession();
    setBusy(true);
    const res = await fetch("/api/account/delete", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({ confirm: confirmDelete }),
    });
    setBusy(false);
    if (!res.ok) return setMessage({ kind: "error", text: "Couldn't delete the account. Please try again." });
    await supabase().auth.signOut();
    await ensureSession();
    const u = await supabase().auth.getUser();
    setUser(u.data.user);
    setConfirmDelete("");
    setMessage({ kind: "ok", text: "Your account was deleted. You're now a new guest on this device." });
  }

  if (loading) return <p className="text-muted">Loading…</p>;
  const guest = isGuest(user);

  return (
    <div className="space-y-4">
      {message && (
        <p role="status" data-testid="account-message"
          className={`rounded-xl border p-3 text-sm ${message.kind === "ok" ? "border-win/40 bg-win/10 text-green-100" : "border-loss/40 bg-loss/10 text-red-100"}`}>
          {message.text}
        </p>
      )}

      {guest ? (
        <section className="space-y-3 rounded-2xl border border-line bg-navy-900 p-4" aria-label="Your account">
          <div>
            <h2 className="text-lg font-bold" data-testid="account-status">You&apos;re playing as a guest</h2>
            <p className="text-sm text-muted">
              {flow === "save"
                ? "Save your progress so your points and streaks follow you to any device. We'll email you a code: no password."
                : "Sign in to an account you already saved. Picks made as a guest on this device stay with the guest."}
            </p>
          </div>

          {step === "email" ? (
            <form onSubmit={sendCode} className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="email">Email</label>
              <input id="email" type="email" inputMode="email" autoComplete="email" className={input} value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
              <button className={primary} disabled={busy}>{busy ? "Sending…" : flow === "save" ? "Save my progress" : "Send sign-in code"}</button>
            </form>
          ) : (
            <form onSubmit={verify} className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="code">6-digit code</label>
              <input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} className={`${input} tracking-[0.4em]`}
                value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" required />
              <button className={primary} disabled={busy}>{busy ? "Checking…" : "Confirm"}</button>
              <button type="button" className="min-h-11 w-full text-sm text-muted underline" onClick={() => { setStep("email"); setMessage(null); }}>
                Use a different email or resend
              </button>
            </form>
          )}

          {OAUTH_PROVIDERS.length > 0 && (
            <div className="space-y-2 border-t border-line pt-3">
              {OAUTH_PROVIDERS.map((p) => (
                <button key={p} className={secondary} onClick={() => oauth(p)}>Continue with {p === "google" ? "Google" : "Apple"}</button>
              ))}
            </div>
          )}

          <button className="min-h-11 w-full text-sm text-accent underline" onClick={() => reset(flow === "save" ? "signin" : "save")}>
            {flow === "save" ? "Already saved an account? Sign in" : "New here? Save this guest's progress instead"}
          </button>
        </section>
      ) : (
        <section className="space-y-3 rounded-2xl border border-line bg-navy-900 p-4" aria-label="Your account">
          <h2 className="text-lg font-bold" data-testid="account-status">Signed in</h2>
          <p className="text-sm text-muted">{user?.email}</p>
          <Link href="/profile" className={`${secondary} flex items-center justify-center`}>Go to my profile</Link>
          <button className={secondary} onClick={doSignOut}>Sign out</button>
        </section>
      )}

      {!guest && (
        <details className="rounded-2xl border border-loss/30 bg-navy-900 p-4">
          <summary className="min-h-11 cursor-pointer content-center font-semibold text-red-200">Delete account</summary>
          <div className="mt-2 space-y-2 text-sm text-muted">
            <p>This removes your name and email and blocks the sign-in. Your past picks stay in league and leaderboard history as an anonymous fan, so standings don&apos;t change. This can&apos;t be undone.</p>
            <label htmlFor="confirm-delete" className="block font-medium text-white">Type DELETE to confirm</label>
            <input id="confirm-delete" className={input} value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} autoComplete="off" />
            <button className="min-h-12 w-full rounded-xl bg-loss px-4 font-bold text-white disabled:opacity-40"
              disabled={confirmDelete !== "DELETE" || busy} onClick={deleteAccount}>
              Delete my account
            </button>
          </div>
        </details>
      )}
    </div>
  );
}
