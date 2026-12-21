import { createClient } from "@supabase/supabase-js";

/** Server-side reads of public data (anon key, RLS applies). */
export function serverSupabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
  });
}
