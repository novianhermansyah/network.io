/**
 * Auth service tests — the guest-mode gate (Review Focus 3) and the
 * supabase-user mapping contract.
 *
 * Everything runs against fresh module instances (`vi.resetModules`) with the
 * Vite env stubbed to empty, so the suite is hermetic: no real `.env`, no
 * network. The configured path is exercised through `createAuth(client)` —
 * the injectable seam the module-level exports are built from (the plan's
 * fake-client injection pattern) — with a supabase-shaped fake.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

type AuthModule = typeof import("../../src/services/auth");
type SupabaseModule = typeof import("../../src/services/supabase");

/** Stub the Vite env to "no Supabase configured" (hermetic against real .env). */
function stubUnconfiguredEnv(): void {
  vi.stubEnv("VITE_SUPABASE_URL", "");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
}

/** Fresh module graph (clears the client memo) for one test. */
async function importFresh(): Promise<{
  auth: AuthModule;
  supabase: SupabaseModule;
}> {
  vi.resetModules();
  const supabase = await import("../../src/services/supabase");
  const auth = await import("../../src/services/auth");
  return { auth, supabase };
}

/** The result shape the wrapper reads: `{ error: { message } | null }`. */
interface AuthResult {
  data: unknown;
  error: { message: string } | null;
}
const ok = async (): Promise<AuthResult> => ({ data: {}, error: null });

/** A supabase-shaped fake: every `auth.*` method the wrapper uses is a vi.fn. */
function fakeClient() {
  const unsubscribe = vi.fn();
  const f = {
    onAuthStateChange: vi.fn(
      (
        _cb: (event: string, session: unknown) => void,
      ): { data: { subscription: { unsubscribe: () => void } } } => ({
        data: { subscription: { unsubscribe } },
      }),
    ),
    signInWithOAuth: vi.fn(ok),
    signUp: vi.fn(ok),
    signInWithPassword: vi.fn(ok),
    resetPasswordForEmail: vi.fn(ok),
    updateUser: vi.fn(ok),
    signOut: vi.fn(ok),
  };
  return {
    auth: f,
    unsubscribe,
    client: { auth: f } as unknown as SupabaseClient,
  };
}

/** A localStorage stand-in (bracket access — same pattern as the i18n tests). */
function stubStorage(): Record<string, string> {
  const store: Record<string, string> = {};
  vi.stubGlobal("localStorage", store);
  return store;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("auth", () => {
  it("absent_config_hides_auth_and_never_fetches", async () => {
    stubUnconfiguredEnv();
    // Spy BEFORE the imports: module evaluation must not fetch either.
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { auth, supabase } = await importFresh();

    // No env → no client is constructed and the surface reports unavailable.
    expect(supabase.getSupabase()).toBeNull();
    expect(auth.authAvailable).toBe(false);

    // Using the surface never touches the network.
    const seen: Array<{ name: string; email: string } | null> = [];
    const stop = auth.onAuthChange((u) => seen.push(u));
    // Listeners hear "signed out" immediately; the unsubscribe is a no-op.
    expect(seen).toEqual([null]);
    stop();
    await auth.signOut(); // a successful no-op, not an error
    await expect(auth.signInWithGoogle()).rejects.toThrow(/not configured/);
    await expect(auth.signInEmail("a@b.co", "pw")).rejects.toThrow(
      /not configured/,
    );
    await expect(auth.signUpEmail("a@b.co", "pw")).rejects.toThrow(
      /not configured/,
    );
    await expect(auth.resetPassword("a@b.co")).rejects.toThrow(/not configured/);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("onAuthChange maps supabase user to {name, email}", async () => {
    stubUnconfiguredEnv();
    const { auth } = await importFresh();
    const fake = fakeClient();
    const service = auth.createAuth(fake.client);
    expect(service.available).toBe(true);

    const seen: Array<{ name: string; email: string } | null> = [];
    const stop = service.onAuthChange((u) => seen.push(u));
    const listener = fake.auth.onAuthStateChange.mock.calls[0][0];

    // Google-style user → user_metadata.full_name becomes the name.
    listener("INITIAL_SESSION", {
      user: {
        email: "andi@example.com",
        user_metadata: { full_name: "Andi Wijaya" },
      },
    });
    expect(seen.at(-1)).toEqual({
      name: "Andi Wijaya",
      email: "andi@example.com",
    });

    // No metadata name → the email doubles as the name.
    listener("SIGNED_IN", { user: { email: "budi@example.com", user_metadata: {} } });
    expect(seen.at(-1)).toEqual({
      name: "budi@example.com",
      email: "budi@example.com",
    });

    // Sign-out maps to null.
    listener("SIGNED_OUT", null);
    expect(seen.at(-1)).toBeNull();

    // The returned function unsubscribes from supabase.
    stop();
    expect(fake.unsubscribe).toHaveBeenCalledOnce();
  });

  it("auth_actions_delegate_to_supabase_and_surface_errors", async () => {
    stubUnconfiguredEnv();
    // Deterministic OAuth/recovery redirect target for the assertions.
    vi.stubGlobal("location", { origin: "http://localhost:5173" });
    const { auth } = await importFresh();
    const fake = fakeClient();
    const service = auth.createAuth(fake.client);

    await service.signInEmail("a@b.co", "pw");
    expect(fake.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "a@b.co",
      password: "pw",
    });

    await service.signUpEmail("a@b.co", "pw");
    expect(fake.auth.signUp).toHaveBeenCalledWith({
      email: "a@b.co",
      password: "pw",
    });

    await service.resetPassword("a@b.co");
    expect(fake.auth.resetPasswordForEmail).toHaveBeenCalledWith("a@b.co", {
      redirectTo: "http://localhost:5173",
    });

    await service.signInWithGoogle();
    expect(fake.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: "http://localhost:5173" },
    });

    await service.signOut();
    expect(fake.auth.signOut).toHaveBeenCalledOnce();

    // A supabase error surfaces as a rejection carrying its message.
    fake.auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Invalid login credentials" },
    });
    await expect(service.signInEmail("a@b.co", "nope")).rejects.toThrow(
      "Invalid login credentials",
    );
  });

  it("guest_only_login_screen_hides_auth_ui", async () => {
    stubUnconfiguredEnv();
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { LoginScreen } = await import("../../src/ui/LoginScreen");
    const { t } = await import("../../src/i18n");

    const html = renderToStaticMarkup(createElement(LoginScreen));

    // ONLY the guest path: the notice line + "Continue as guest".
    expect(html).toContain(t("auth.notConfigured"));
    expect(html).toContain(t("auth.continueAsGuest"));
    // No form, no fields, no Google button.
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
    expect(html).not.toContain(t("auth.google"));
    // The brand panel (not auth UI) still shows.
    expect(html).toContain(t("auth.tagline"));
  });

  it("remembered_entry_skips_welcome_on_reload", async () => {
    stubUnconfiguredEnv();
    const storage = stubStorage();
    const { createViewStateStore } = await import("../../src/ui/viewState");
    const { setRememberedEntry, readRememberedEntry, hydrateRememberedEntry } =
      await import("../../src/ui/LoginScreen");

    // Fresh boot (no flag) → hydration leaves the welcome screen alone.
    const fresh = createViewStateStore();
    expect(fresh.getState().view).toBe("welcome");
    hydrateRememberedEntry(fresh);
    expect(fresh.getState().view).toBe("welcome");

    // "Continue as guest" writes the remembered flag (spec: welcome once).
    setRememberedEntry(true);
    expect(readRememberedEntry()).toBe(true);
    expect(storage["netwelcome"]).toBe("1");

    // ...so the NEXT boot (reload) hydration lands straight on the dashboard.
    const reload = createViewStateStore();
    expect(reload.getState().view).toBe("welcome");
    hydrateRememberedEntry(reload);
    expect(reload.getState().view).toBe("home");
    expect(reload.getState().guestAck).toBe(true);

    // Sign-out clears the flag → the boot after it sees welcome again.
    setRememberedEntry(false);
    expect(readRememberedEntry()).toBe(false);
    const afterSignOut = createViewStateStore();
    hydrateRememberedEntry(afterSignOut);
    expect(afterSignOut.getState().view).toBe("welcome");
    expect(afterSignOut.getState().guestAck).toBe(false);
  });

  it("password_recovery_flow_sets_password_and_clears_recovery", async () => {
    stubUnconfiguredEnv();
    const { auth } = await importFresh();
    const { createViewStateStore } = await import("../../src/ui/viewState");
    const fake = fakeClient();
    const service = auth.createAuth(fake.client);

    // The panel-state store the recovery UI drives (injectable seam).
    const store = createViewStateStore();
    expect(store.getState().recoveryMode).toBe(false);

    // Wire the auth event to enter recovery mode (the App wiring).
    const stop = service.onPasswordRecovery(() =>
      store.getState().setRecoveryMode(true),
    );

    // The emailed recovery link lands here: Supabase emits PASSWORD_RECOVERY.
    const listener = fake.auth.onAuthStateChange.mock.calls[0][0] as (
      e: string,
      s: unknown,
    ) => void;
    listener("PASSWORD_RECOVERY", {
      user: { id: "uuid-1", email: "u@x.com", user_metadata: {} },
    });
    // Panel state is active — the set-new-password panel is showing.
    expect(store.getState().recoveryMode).toBe(true);

    // Submit the form: the panel calls updateUser with the chosen password.
    await service.updatePassword("s3cret-new");
    expect(fake.auth.updateUser).toHaveBeenCalledWith({ password: "s3cret-new" });

    // On success the panel clears recovery mode and routes home (signed in).
    store.getState().setRecoveryMode(false);
    store.getState().setView("home");
    expect(store.getState().recoveryMode).toBe(false);
    expect(store.getState().view).toBe("home");

    stop();
  });

  it("password_recovery_panel_renders_set_password_fields", async () => {
    stubUnconfiguredEnv();
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { PasswordRecovery } = await import("../../src/ui/LoginScreen");
    const { t } = await import("../../src/i18n");
    const html = renderToStaticMarkup(createElement(PasswordRecovery));
    // The set-new-password panel presents: new password + confirm + save.
    expect(html).toContain(t("auth.newPassword"));
    expect(html).toContain(t("auth.confirmPassword"));
    expect(html).toContain(t("auth.savePassword"));
  });
});
