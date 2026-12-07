import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dictionaries,
  en,
  resolveInitialLang,
  t,
  useLang,
} from "../../src/i18n/index";

/**
 * A minimal localStorage stand-in. Bracket access (`storage['netlang']`)
 * is what the module uses, so a plain object is enough — `vi.stubGlobal`
 * installs it as `globalThis.localStorage`.
 */
function stubStorage(): Record<string, string> {
  const store: Record<string, string> = {};
  vi.stubGlobal("localStorage", store);
  return store;
}

describe("i18n", () => {
  beforeEach(() => {
    // Start each test on a known language.
    useLang.getState().setLang("en");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("missing_key_falls_back_to_english", () => {
    // An unregistered language code has no dictionary → every lookup falls back
    // to English (id is registered now, so test the fallback path with `xx`).
    useLang.getState().setLang("xx");

    // A key present in `en` but absent from the active dictionary → English.
    expect(t("nav.paths")).toBe(en["nav.paths"]);
    expect(t("nav.paths")).toBe("Paths");

    // A key missing everywhere → the key itself (NEVER blank).
    expect(t("unknown.key")).toBe("unknown.key");
  });

  it("id_dictionary_resolves_translations", () => {
    // `id` ships a full dictionary now: lookups resolve to the Indonesian string.
    useLang.getState().setLang("id");
    expect(t("nav.paths")).toBe("Jalur");
    expect(t("home.continue")).toBe("Lanjutkan belajar");
  });

  it("lang initialization precedence holds", () => {
    // ?lang=xx wins over everything.
    expect(
      resolveInitialLang({ urlParam: "xx", stored: "id", navigatorLang: "en-US" }),
    ).toBe("xx");

    // Stored value wins over the navigator.
    expect(
      resolveInitialLang({ urlParam: null, stored: "id", navigatorLang: "en-US" }),
    ).toBe("id");

    // Navigator prefix wins over the default ('id-ID' → 'id').
    expect(
      resolveInitialLang({ urlParam: null, stored: null, navigatorLang: "id-ID" }),
    ).toBe("id");

    // Nothing available → 'en'.
    expect(
      resolveInitialLang({ urlParam: null, stored: null, navigatorLang: null }),
    ).toBe("en");
  });

  it("setLang persists to localStorage", () => {
    const storage = stubStorage();
    expect(storage["netlang"]).toBeUndefined();

    useLang.getState().setLang("id");
    expect(storage["netlang"]).toBe("id");

    useLang.getState().setLang("en");
    expect(storage["netlang"]).toBe("en");
  });

  it("useLang is a hook-callable store and dictionaries is exported", () => {
    // `create()`-bound store: callable as a hook (both `useLang()` and
    // `useLang(sel)`) AND carries the store API. The old vanilla store was a
    // plain object (`typeof === 'object'`) that TypeErrored on `useLang()`.
    expect(typeof useLang).toBe("function");
    expect(typeof useLang.getState).toBe("function");
    expect(typeof useLang.getState().setLang).toBe("function");
    expect(typeof useLang.getState().lang).toBe("string");

    // `dictionaries` is importable (Learning Paths contract surface) and `en`
    // is registered — the entry the picker lists and `t` falls back to.
    expect(dictionaries["en"]).toBe(en);
    expect(Object.keys(dictionaries)).toContain("en");
  });
});
