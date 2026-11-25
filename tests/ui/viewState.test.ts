import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createViewStateStore,
  initialView,
} from "../../src/ui/viewState";

describe("viewState", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("setView switches the active view", () => {
    const store = createViewStateStore();
    store.getState().setView("sandbox");
    expect(store.getState().view).toBe("sandbox");

    store.getState().setView("labs");
    expect(store.getState().view).toBe("labs");
  });

  it("guest acknowledgement flips the flag", () => {
    const store = createViewStateStore();
    expect(store.getState().guestAck).toBe(false);

    store.getState().acknowledgeGuest();
    expect(store.getState().guestAck).toBe(true);
  });

  it("initial view: welcome until guestAck or user, then home", () => {
    // Fresh state (no user, no ack) starts on the welcome screen.
    const fresh = createViewStateStore();
    expect(fresh.getState().view).toBe("welcome");
    expect(initialView(fresh.getState())).toBe("welcome");

    // After acknowledgeGuest(), the next init lands on home.
    fresh.getState().acknowledgeGuest();
    expect(initialView(fresh.getState())).toBe("home");
    const nextInit = createViewStateStore({
      guestAck: fresh.getState().guestAck,
      user: fresh.getState().user,
    });
    expect(nextInit.getState().view).toBe("home");

    // A signed-in user also skips the welcome screen without an ack.
    const signedIn = createViewStateStore({
      user: { name: "Andi", email: "andi@example.com" },
    });
    expect(signedIn.getState().view).toBe("home");
  });

  it("sign-out clears recovery mode", async () => {
    // Hermetic graph (same pattern as the auth tests): no Supabase config,
    // so the remote `signOut()` is a successful no-op and nothing fetches.
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
    vi.resetModules();
    const { handleSignOut } = await import("../../src/ui/Shell");
    const { viewStore } = await import("../../src/ui/viewState");

    // Mid-recovery: the set-password overlay is armed (PASSWORD_RECOVERY).
    viewStore.getState().setRecoveryMode(true);

    // The user menu's sign-out handler runs (remote call is fire-and-forget).
    handleSignOut();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The overlay must not outlive the session (stuck-overlay regression).
    expect(viewStore.getState().recoveryMode).toBe(false);
  });
});
