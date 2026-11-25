/**
 * The Supabase client factory: the ONE place external configuration is read.
 * Guest mode is the default — when `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`
 * are absent there is NO client and NOTHING touches the network (Review Focus 3).
 * The `@supabase/supabase-js` import below is safe unconfigured: no client is
 * constructed and the library performs no I/O at import time.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The memoized client. `undefined` = not resolved yet, `null` = unconfigured
 * (guest-only mode), otherwise the live client. Memoized so every consumer
 * shares one client (and one auth-state listener set).
 */
let cached: SupabaseClient | null | undefined;

/**
 * The Supabase client, or `null` when the app is unconfigured (guest-only
 * mode). Never constructs a client and never touches the network when the
 * env values are missing.
 */
export function getSupabase(): SupabaseClient | null {
  if (cached !== undefined) return cached;
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  cached = url && anonKey ? createClient(url, anonKey) : null;
  return cached;
}
