/**
 * PWA wiring (P4 T4): registration is production-only, absent-API safe,
 * and a failure NEVER throws into the app.
 *
 * `import.meta.env.PROD` is stubbed with `vi.stubEnv` so both the
 * dev/test path and the production path are exercised without a real
 * build. `navigator.serviceWorker` is defined per test and removed after.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

async function importFresh() {
  vi.resetModules();
  return import("../../src/ui/pwa");
}

/**
 * Vite types `import.meta.env.PROD` as boolean, but `vi.stubEnv` takes
 * strings. This helper keeps the call sites typed without sprinkling
 * casts through the assertions.
 */
function stubProd(value: boolean): void {
  (vi.stubEnv as (name: string, val: string) => void)("PROD", String(value));
}

function stubServiceWorker(value: unknown): void {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
});

describe("registerServiceWorker", () => {
  it("does nothing outside a production build", async () => {
    stubProd(false);
    const register = vi.fn();
    stubServiceWorker({ register });
    const { registerServiceWorker } = await importFresh();
    expect(await registerServiceWorker()).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("returns false when the browser has no service worker API", async () => {
    stubProd(true);
    const { registerServiceWorker } = await importFresh();
    expect(await registerServiceWorker()).toBe(false);
  });

  it("never throws when registration fails", async () => {
    stubProd(true);
    stubServiceWorker({
      register: vi.fn().mockRejectedValue(new Error("blocked")),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { registerServiceWorker } = await importFresh();
    await expect(registerServiceWorker()).resolves.toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("registers once in production and reports success", async () => {
    stubProd(true);
    const register = vi.fn().mockResolvedValue({ waiting: null });
    stubServiceWorker({ register });
    const { registerServiceWorker } = await importFresh();
    expect(await registerServiceWorker()).toBe(true);
    expect(register).toHaveBeenCalledTimes(1);
    // The worker URL is the Vite-emitted asset, not a hardcoded path.
    const [url, opts] = register.mock.calls[0];
    expect(typeof url).toBe("string");
    expect(opts).toEqual({ scope: "./" });
  });
});