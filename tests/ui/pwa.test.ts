/**
 * PWA wiring (P4 T4): registration is production-only, absent-API safe,
 * and a failure NEVER throws into the app.
 *
 * Production is passed in as an argument (`registerServiceWorker(isProd)`),
 * so the test does not have to fake Vite's build-time `import.meta.env.PROD`
 * — `vi.stubEnv` cannot faithfully flip a boolean that Vite bakes in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVICE_WORKER_URL, registerServiceWorker } from "../../src/ui/pwa";

function stubServiceWorker(value: unknown): void {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
});

describe("registerServiceWorker", () => {
  it("does nothing outside a production build", async () => {
    const register = vi.fn();
    stubServiceWorker({ register });
    expect(await registerServiceWorker(false)).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("returns false when the browser has no service worker API", async () => {
    expect(await registerServiceWorker(true)).toBe(false);
  });

  it("never throws when registration fails", async () => {
    stubServiceWorker({
      register: vi.fn().mockRejectedValue(new Error("blocked")),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(registerServiceWorker(true)).resolves.toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("registers once in production and reports success", async () => {
    const register = vi.fn().mockResolvedValue({ waiting: null });
    stubServiceWorker({ register });
    expect(await registerServiceWorker(true)).toBe(true);
    expect(register).toHaveBeenCalledTimes(1);
    // The worker is the static file Vite copies from public/.
    const [url, opts] = register.mock.calls[0];
    expect(url).toBe(SERVICE_WORKER_URL);
    expect(opts).toEqual({ scope: "./" });
  });

  it("posts SKIP_WAITING to a worker that is already waiting", async () => {
    const postMessage = vi.fn();
    stubServiceWorker({
      register: vi.fn().mockResolvedValue({ waiting: { postMessage } }),
    });
    expect(await registerServiceWorker(true)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  });
});