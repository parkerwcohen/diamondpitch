"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { call } from "@/lib/social";

/** Shown only to staff. The admin page and every admin action re-check the role in the database. */
export function AdminLink() {
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => { call<{ role: string | null }>("get_my_admin_role").then((r) => r.ok && setRole(r.role)); }, []);
  if (!role) return null;
  return (
    <Link href="/admin" className="flex min-h-14 items-center gap-3 rounded-2xl border border-line bg-navy-900 px-4 font-semibold" data-testid="admin-link">
      <span aria-hidden className="w-6 text-center text-lg">🛡</span>Admin<span aria-hidden className="ml-auto text-muted">›</span>
    </Link>
  );
}
