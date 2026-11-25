/**
 * i18n skeleton: a flat key→string English dictionary, a `t()` lookup with
 * English-then-key fallback, and a `useLang` zustand slice holding the active
 * language. This is the seam every new UI string flows through — the Learning
 * Paths project adds an `id` dictionary against this exact contract.
 *
 * Deliberately minimal (YAGNI): plain dot-namespaced keys, no ICU plurals and
 * no interpolation engine. `t()` returns whole strings; callers compose.
 */
import { create, type UseBoundStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";

/**
 * The English dictionary. Its keys form the typed translation contract
 * (`TKey`); its values are the English strings shown when no better
 * translation exists. Shape: `Record<string, string>`.
 */
export const en = {
  "nav.paths": "Paths",
  "nav.labs": "Labs",
  "nav.sandbox": "Sandbox",

  "shell.welcome": "Welcome to Network.io",
  "shell.signInComingSoon": "Sign-in is coming soon.",
  "shell.dashboard": "Dashboard",
  "shell.comingSoon": "Coming soon.",
  "shell.learningPaths": "Learning Paths",

  "panel.device": "Device",
  "panel.console": "Console",
  "panel.log": "Log",
  "panel.lab": "Lab",

  "lab.run": "Run",
  "lab.author": "Author",

  "toolbar.addPc": "Add PC",
  "toolbar.addSwitch": "Add Switch",
  "toolbar.addRouter": "Add Router",
} satisfies Record<string, string>;

/** The key contract every translation dictionary must satisfy. */
export type TKey = keyof typeof en;

/**
 * The available language dictionaries, keyed by language code. `en` ships
 * now; the Learning Paths project registers `id` here (mutate this object or
 * extend its literal) and it appears in the picker automatically (the picker
 * lists `Object.keys(dictionaries)`). Exported as part of the Learning Paths
 * contract surface alongside `t` / `TKey` / `useLang`.
 */
export const dictionaries: Record<string, Record<string, string>> = { en };

/** The language codes the picker offers. */
export function availableLangs(): string[] {
  return Object.keys(dictionaries);
}

/** The active-language slice: a vanilla zustand store (bind via `useStore`). */
export interface LangState {
  /** The active language code (e.g. `"en"`). */
  lang: string;
  /** Switch the active language and persist the choice. */
  setLang(l: string): void;
}

/**
 * A hook-callable zustand store: the result of `create()` works BOTH as a React
 * hook (`useLang()` / `useLang(sel)`) and as a plain store
 * (`useStore(useLang, sel)` / `useLang.getState()`).
 */
export type LangStore = UseBoundStore<StoreApi<LangState>>;

/** The external inputs that decide the starting language. */
export interface LangSources {
  /** The `?lang=` URL parameter, if any. */
  urlParam?: string | null;
  /** The persisted `localStorage['netlang']` value, if any. */
  stored?: string | null;
  /** The `navigator.language` BCP-47 tag, if any. */
  navigatorLang?: string | null;
}

/**
 * Reduce a raw language tag to a bare code: `"id-ID"` → `"id"`, `" en "` →
 * `"en"`. Empty/null input yields `undefined` so callers can chain.
 */
function normalizeLang(raw?: string | null): string | undefined {
  if (raw == null) return undefined;
  const code = raw.trim().split(/[-_]/)[0].toLowerCase();
  return code === "" ? undefined : code;
}

/**
 * Resolve the starting language from (in precedence order): the `?lang=`
 * URL parameter, the stored `localStorage['netlang']`, the `navigator.language`
 * prefix, then the `"en"` default. Pure so tests can drive precedence without
 * a live environment.
 */
export function resolveInitialLang(sources: LangSources): string {
  return (
    normalizeLang(sources.urlParam) ??
    normalizeLang(sources.stored) ??
    normalizeLang(sources.navigatorLang) ??
    "en"
  );
}

function readUrlParam(): string | null {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get("lang");
  } catch {
    return null;
  }
}

function readStored(): string | null {
  try {
    const ls = globalThis.localStorage;
    return ls ? (ls["netlang"] as string | undefined) ?? null : null;
  } catch {
    return null;
  }
}

function readNavigatorLang(): string | null {
  try {
    return globalThis.navigator?.language ?? null;
  } catch {
    return null;
  }
}

/** Read the live sources from the environment. */
function readSources(): LangSources {
  return {
    urlParam: readUrlParam(),
    stored: readStored(),
    navigatorLang: readNavigatorLang(),
  };
}

function storeLang(l: string): void {
  try {
    const ls = globalThis.localStorage;
    if (ls) ls["netlang"] = l;
  } catch {
    /* storage unavailable (private mode / node) — skip persistence */
  }
}

/**
 * Create a language store. `init` optionally forces the starting language;
 * otherwise it resolves from the environment via `resolveInitialLang`. Built
 * with zustand `create()` so the result works BOTH as a React hook and as a
 * store (see `LangStore`).
 */
export function createLangStore(init?: string): LangStore {
  return create<LangState>()((set) => ({
    lang: init ?? resolveInitialLang(readSources()),
    setLang: (l) => {
      storeLang(l);
      set({ lang: l });
    },
  }));
}

/**
 * The app-wide language store. A zustand `create()` binding: call it as a hook
 * (`useLang()` or `useLang(sel)`) in components, or use the store API directly
 * (`useStore(useLang, sel)` / `useLang.getState()`). Starts resolved from the
 * URL / storage / navigator / `"en"`.
 */
export const useLang: LangStore = createLangStore();

/**
 * Translate `key` into the active language: the active dictionary first, then
 * English, then the key itself. Never returns a blank string.
 */
export function t(key: string): string {
  const lang = useLang.getState().lang;
  const value = dictionaries[lang]?.[key];
  if (value) return value;
  const fallback = (en as Record<string, string>)[key];
  if (fallback) return fallback;
  return key;
}
