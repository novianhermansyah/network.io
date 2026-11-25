/**
 * The auth wrapper: a thin, testable seam over `@supabase/supabase-js`
 * (Google OAuth, email/password, password recovery, sign-out, auth-state
 * subscription). `createAuth(client)` is the injectable seam — tests hand it
 * a fake client; the module-level exports are the pinned surface wired to
 * `getSupabase()`.
 *
 * Guest mode contract (Review Focus 3): with no client the surface is inert —
 * `authAvailable` is false, the sign-in actions reject without any network
 * call, `signOut` is a successful no-op, and `onAuthChange` immediately
 * reports "signed out".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabase } from "./supabase";

/** A signed-in user as the shell tracks them (same shape as viewState's). */
export interface AuthUser {
  name: string;
  email: string;
}

/** The auth surface. Every method is safe to call with or without config. */
export interface AuthService {
  /** True only when a Supabase client exists (i.e. login is configured). */
  readonly available: boolean;
  /** Start the Google OAuth redirect flow. */
  signInWithGoogle(): Promise<void>;
  /** Email/password sign-up (Supabase may require email confirmation). */
  signUpEmail(email: string, password: string): Promise<void>;
  /** Email/password sign-in. */
  signInEmail(email: string, password: string): Promise<void>;
  /** Send the Supabase password-recovery email. */
  resetPassword(email: string): Promise<void>;
  /**
   * Set a new password on the signed-in account (the recovery session).
   * Rejects when unconfigured or supabase returns an error.
   */
  updatePassword(password: string): Promise<void>;
  /** Sign out. A successful no-op when nothing is configured. */
  signOut(): Promise<void>;
  /**
   * Subscribe to auth-state changes. The callback receives the mapped user
   * (`null` = signed out); the returned function unsubscribes. Without a
   * client the callback fires once with `null` and the unsubscribe is a no-op.
   */
  onAuthChange(cb: (u: AuthUser | null) => void): () => void;
  /**
   * Task 5: like `onAuthChange` but the payload includes the supabase
   * `user.id` as `key` (needed for sync's `accountKey`). Additive — existing
   * `onAuthChange` consumers are unaffected.
   */
  onAuthStateChange(
    cb: (u: AuthUserWithKey | null) => void,
  ): () => void;
  /**
   * Subscribe to Supabase's `PASSWORD_RECOVERY` event — fired when the emailed
   * recovery link signs the user into a recovery session. The callback runs
   * when the app should present the set-new-password panel; the returned
   * function unsubscribes. Additive — existing consumers are unaffected.
   */
  onPasswordRecovery(cb: () => void): () => void;
}

/** A user as the sync layer sees them: the supabase `user.id` plus display info. */
export interface AuthUserWithKey {
  key: string;
  name: string;
  email: string;
}

/** The structural slice of a supabase user the mapping reads. */
interface SupabaseUserLike {
  id?: string | null;
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
}

/**
 * Map a supabase user to the shell's `{ name, email }`: the Google
 * `full_name` metadata first, then `name`, then the email itself.
 */
function mapUser(u: SupabaseUserLike | null): AuthUser | null {
  if (!u) return null;
  const meta = u.user_metadata ?? {};
  const email = u.email ?? "";
  const name =
    (typeof meta.full_name === "string" && meta.full_name) ||
    (typeof meta.name === "string" && meta.name) ||
    email;
  return { name, email };
}

/**
 * Map a supabase user to `{ key, name, email }` where `key` is the
 * supabase `user.id` — the `AccountKey` sync needs.
 */
function mapUserWithKey(u: SupabaseUserLike | null): AuthUserWithKey | null {
  if (!u) return null;
  const mapped = mapUser(u);
  if (!mapped) return null;
  return { key: u.id ?? "", ...mapped };
}

/** The redirect target for OAuth / recovery links: back to this app. */
function redirectTo(): string | undefined {
  return globalThis.location?.origin;
}

/** Throw a supabase `{ error }` result's message as a plain Error. */
function throwIfError(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

/**
 * Build the auth surface over a client. `client === null` builds the inert
 * guest-mode surface (see the module contract above).
 */
export function createAuth(client: SupabaseClient | null): AuthService {
  const unavailable = () =>
    Promise.reject(new Error("auth is not configured"));

  return {
    available: client !== null,

    signInWithGoogle() {
      if (!client) return unavailable();
      return client.auth
        .signInWithOAuth({
          provider: "google",
          options: { redirectTo: redirectTo() },
        })
        .then(({ error }) => {
          throwIfError(error);
        });
    },

    signUpEmail(email, password) {
      if (!client) return unavailable();
      return client.auth.signUp({ email, password }).then(({ error }) => {
        throwIfError(error);
      });
    },

    signInEmail(email, password) {
      if (!client) return unavailable();
      return client.auth
        .signInWithPassword({ email, password })
        .then(({ error }) => {
          throwIfError(error);
        });
    },

    resetPassword(email) {
      if (!client) return unavailable();
      return client.auth
        .resetPasswordForEmail(email, { redirectTo: redirectTo() })
        .then(({ error }) => {
          throwIfError(error);
        });
    },

    updatePassword(password) {
      if (!client) return unavailable();
      return client.auth.updateUser({ password }).then(({ error }) => {
        throwIfError(error);
      });
    },

    signOut() {
      if (!client) return Promise.resolve();
      return client.auth.signOut().then(({ error }) => {
        throwIfError(error);
      });
    },

    onAuthChange(cb) {
      if (!client) {
        cb(null);
        return () => {};
      }
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        cb(mapUser(session?.user ?? null));
      });
      return () => data.subscription.unsubscribe();
    },

    onAuthStateChange(cb) {
      if (!client) {
        cb(null);
        return () => {};
      }
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        cb(mapUserWithKey(session?.user ?? null));
      });
      return () => data.subscription.unsubscribe();
    },

    onPasswordRecovery(cb) {
      if (!client) return () => {};
      const { data } = client.auth.onAuthStateChange((event, _session) => {
        if (event === "PASSWORD_RECOVERY") cb();
      });
      return () => data.subscription.unsubscribe();
    },
  };
}

/**
 * The app-wide auth surface, wired to the live client. These are the pinned
 * exports: `authAvailable` plus one function per auth action.
 */
const defaultAuth: AuthService = createAuth(getSupabase());

/** True only when a Supabase client exists (i.e. login is configured). */
export const authAvailable: boolean = defaultAuth.available;
/** Start the Google OAuth redirect flow. Rejects when unconfigured. */
export const signInWithGoogle = (): Promise<void> =>
  defaultAuth.signInWithGoogle();
/** Email/password sign-up. Rejects when unconfigured. */
export const signUpEmail = (email: string, password: string): Promise<void> =>
  defaultAuth.signUpEmail(email, password);
/** Email/password sign-in. Rejects when unconfigured. */
export const signInEmail = (email: string, password: string): Promise<void> =>
  defaultAuth.signInEmail(email, password);
/** Send the Supabase password-recovery email. Rejects when unconfigured. */
export const resetPassword = (email: string): Promise<void> =>
  defaultAuth.resetPassword(email);
/** Set a new password on the signed-in (recovery) account. */
export const updatePassword = (password: string): Promise<void> =>
  defaultAuth.updatePassword(password);
/** Sign out. A successful no-op when unconfigured. */
export const signOut = (): Promise<void> => defaultAuth.signOut();
/** Subscribe to auth-state changes; returns the unsubscribe function. */
export const onAuthChange = (cb: (u: AuthUser | null) => void): (() => void) =>
  defaultAuth.onAuthChange(cb);
/**
 * Task 5: like `onAuthChange` but includes the supabase `user.id` as `key`
 * (the `AccountKey` sync needs). Additive — existing consumers unaffected.
 */
export const onAuthStateChange = (
  cb: (u: AuthUserWithKey | null) => void,
): (() => void) => defaultAuth.onAuthStateChange(cb);
/**
 * Subscribe to Supabase's `PASSWORD_RECOVERY` event (the emailed recovery link
 * signs the user into a recovery session). The callback runs when the app
 * should present the set-new-password panel. Additive — existing consumers
 * unaffected.
 */
export const onPasswordRecovery = (cb: () => void): (() => void) =>
  defaultAuth.onPasswordRecovery(cb);
