"use client";
import type { User } from "@supabase/supabase-js";
import { supabase } from "./supabase";

/** OAuth providers switched on for this deployment (needs provider setup in Supabase). */
export const OAUTH_PROVIDERS = (process.env.NEXT_PUBLIC_AUTH_PROVIDERS ?? "")
  .split(",").map((s) => s.trim()).filter((s): s is "google" | "apple" => s === "google" || s === "apple");

export const isGuest = (u: User | null | undefined) => !u || Boolean(u.is_anonymous);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const validEmail = (e: string) => EMAIL_RE.test(e.trim());

/** Turn a Supabase Auth error into something a fan can act on. */
export function friendlyAuthError(e: { message?: string; code?: string } | null | undefined): string {
  const m = (e?.message ?? "").toLowerCase();
  if (e?.code === "email_exists" || m.includes("already been registered") || m.includes("already registered")) {
    return "That email already has an account. Sign in with it instead.";
  }
  if (m.includes("expired") || m.includes("invalid") || e?.code === "otp_expired") return "That code is wrong or expired. Check the latest email or send a new code.";
  if (m.includes("rate limit") || e?.code === "over_email_send_rate_limit") return "Too many emails. Wait a minute and try again.";
  if (m.includes("signups not allowed") || m.includes("user not found")) return "No account with that email. Save your progress first.";
  return "Something went wrong. Please try again.";
}

/** Guest → saved account. Keeps the same user, so every pick and point stays. */
export async function sendUpgradeCode(email: string) {
  return supabase().auth.updateUser({ email: email.trim() });
}
export async function confirmUpgrade(email: string, code: string) {
  return supabase().auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email_change" });
}

/** Sign in to an existing account on this device. */
export async function sendSignInCode(email: string) {
  return supabase().auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false } });
}
export async function confirmSignIn(email: string, code: string) {
  return supabase().auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email" });
}

/** Google/Apple: a guest links the identity (keeps progress); otherwise sign in. */
export async function continueWith(provider: "google" | "apple", guest: boolean) {
  const redirectTo = `${window.location.origin}/account`;
  return guest
    ? supabase().auth.linkIdentity({ provider, options: { redirectTo } })
    : supabase().auth.signInWithOAuth({ provider, options: { redirectTo } });
}

export async function signOut() {
  await supabase().auth.signOut();
}
