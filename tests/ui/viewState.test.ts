import { describe, expect, it } from "vitest";
import {
  createViewStateStore,
  initialView,
} from "../../src/ui/viewState";

describe("viewState", () => {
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
});
