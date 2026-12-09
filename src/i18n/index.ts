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
import { id } from "./id";

/**
 * The English dictionary. Its keys form the typed translation contract
 * (`TKey`); its values are the English strings shown when no better
 * translation exists. Shape: `Record<string, string>`.
 */
export const en = {
  "nav.paths": "Paths",
  "nav.labs": "Labs",
  "nav.sandbox": "Sandbox",
  "nav.home": "Network.io home",
  "nav.main": "Main navigation",

  "shell.comingSoon": "Coming soon.",
  "shell.learningPaths": "Learning Paths",
  "shell.language": "Language",
  "shell.topologyCanvas": "Topology canvas",
  "shell.panels": "Panels",
  "shell.panelTabs": "Panel tabs",
  "shell.deviceInspector": "Device inspector",
  "shell.cliConsole": "CLI console",
  "shell.engineLog": "Engine log",
  "shell.lab": "Lab",
  "shell.packetInspector": "Packet inspector",

  "home.greeting": "Welcome back,",
  "home.welcome": "Welcome",
  "home.continue": "Continue learning",
  "home.continueCta": "Continue",
  "home.lessonsDone": "Lessons done",
  "home.labsPassed": "Labs passed",
  "home.yourPaths": "Your paths",
  "home.noPaths": "No paths yet. Learning paths are coming soon.",
  "home.guestNudge": "Sign in to back up your progress",
  "home.importPrompt": "Import guest progress into this account?",
  "home.importYes": "Yes",
  "home.importNo": "No",

  "auth.tagline": "Learn networking the hands-on way.",
  "auth.badgeLabs": "3D labs",
  "auth.badgePaths": "CCNA paths",
  "auth.badgeFeedback": "Instant feedback",
  "auth.signIn": "Sign in",
  "auth.signUp": "Sign up",
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.google": "Sign in with Google",
  "auth.forgotPassword": "Forgot password?",
  "auth.continueAsGuest": "Continue as guest",
  "auth.noAccount": "Don't have an account?",
  "auth.haveAccount": "Already have an account?",
  "auth.notConfigured": "Sign-in is not configured here. Continue as a guest to use Network.io.",
  "auth.resetSent": "If that address has an account, a password reset email is on its way.",
  "auth.newPassword": "New password",
  "auth.newPasswordHint": "Choose a new password for your account.",
  "auth.confirmPassword": "Confirm new password",
  "auth.savePassword": "Save new password",
  "auth.passwordRequired": "Enter a new password.",
  "auth.passwordMismatch": "Passwords don't match.",
  "auth.checkEmail": "Check your email to confirm your account, then sign in.",
  "auth.emailRequired": "Enter your email address first.",
  "auth.error": "Something went wrong. Please try again.",
  "auth.signOut": "Sign out",
  "auth.userMenu": "User menu",

  "panel.device": "Device",
  "panel.console": "Console",
  "panel.log": "Log",
  "panel.lab": "Lab",
  "panel.packets": "Packets",

  "packets.title": "Packet inspector",
  "packets.empty": "No frames yet. Send a packet to watch it travel link by link.",
  "packets.send": "Send next packet",
  "packets.ping": "Ping",
  "packets.pingSource": "Ping source",
  "packets.pingTarget": "Ping target address",
  "packets.pingNoHosts": "no host devices yet",
  "packets.refresh": "Refresh trace",
  "packets.clear": "Clear trace",
  "packets.pending": "waiting to run",
  "packets.frame": "Frame",
  "packets.none": "No frames captured on this topology.",
  "packets.stepHint":
    "Each step runs the next scheduled event, so a single delivery happens at a time. Select a frame to light its link in the scene and minimap.",

  "lab.run": "Run",
  "lab.author": "Author",

  "lab.sample.heading": "Load sample lab",
  "lab.sample.difficulty": "Difficulty",
  "lab.sample.search": "Search labs by title or topic",
  "lab.sample.empty": "No labs match your search.",

  "lab.run.empty": "No lab loaded. Import a lab JSON file to begin.",
  "lab.run.passed": "Lab passed",
  "lab.run.markPassed": "passed",
  "lab.run.markNotPassed": "not passed",
  "lab.run.hintShow": "Hint",
  "lab.run.hintHide": "Hide hint",
  "lab.run.recheck": "Re-check",
  "lab.run.reset": "Reset lab",
  "lab.run.engineLog": "Lab engine log",

  "lab.file.export": "Export lab JSON",
  "lab.file.import": "Import lab JSON",
  "lab.file.nothingToExport": "Nothing to export.",
  "lab.file.notJson": "Not valid JSON:",
  "lab.file.tooLarge": "Lab file is too large:",
  "lab.external.heading": "Load an external lab",
  "lab.url.heading": "Lab URL",
  "lab.url.placeholder": "https://example.com/my-lab.json",
  "lab.url.load": "Load from URL",
  "lab.url.loading": "Loading…",
  "lab.url.loaded": "Loaded lab",
  "lab.url.unverified": "unverified (no registry pin)",
  "lab.url.notUrl": "Not a valid http(s) URL.",
  "lab.registry.heading": "Lab registry URL",
  "lab.registry.placeholder": "https://example.com/registry.json",
  "lab.registry.open": "Browse registry",
  "lab.registry.empty": "This registry lists no labs.",
  "lab.registry.verified": "sha256 verified",
  "lab.registry.unpinned": "unpinned",

  "lab.author.title": "Title",
  "lab.author.description": "Description",
  "lab.author.objectives": "Objectives",
  "lab.author.noObjectives": "No objectives yet — add one below.",
  "lab.author.remove": "Remove",
  "lab.author.newObjective": "New objective",
  "lab.author.instructionText": "Instruction text",
  "lab.author.check": "Check",
  "lab.author.checkPredicate": "Config match (capture or manual)",
  "lab.author.checkConnectivity": "Connectivity",
  "lab.author.path": "Path",
  "lab.author.suggestedPaths": "Suggested paths",
  "lab.author.noSuggestions": "No suggestions",
  "lab.author.op": "Op",
  "lab.author.value": "Value (JSON or text)",
  "lab.author.captureAdd": "Capture from device & add",
  "lab.author.addObjective": "Add objective",
  "lab.author.from": "From (device id)",
  "lab.author.to": "To (device id)",
  "lab.author.deviceLabel": "Device:",
  "lab.author.noDevice": "none selected (click a device in the scene)",
  "lab.author.exportHint":
    "Export uses the current sandbox topology (devices, placement, and links). Hints, initial config, and other imported fields (author, difficulty, tags, ...) are kept on export; edit them in the JSON to author them.",

  "device.none": "No device selected.",
  "device.id": "ID",
  "device.kind": "Kind",
  "device.ports": "Ports",
  "device.portsPending": "Ports pending engine snapshot.",
  "device.pingPlaceholder": "Ping target IP (e.g. 10.0.0.2)",
  "device.ping": "Ping",
  "device.remove": "Remove device",
  "device.pingFailed": "Command failed (see the log panel).",

  "log.empty": "No engine log entries.",
  "console.selectDevice": "Select a device to open its console.",

  "paths.empty": "No learning paths yet.",
  "paths.heroLabel": "Learning path",
  "paths.allPaths": "All paths",
  "paths.courses": "Courses",
  "paths.badgeLessons": "lessons",
  "paths.badgeCourses": "courses",
  "paths.badgeLabs": "hands-on labs",
  "paths.progress": "Your progress",
  "paths.continue": "Continue learning",
  "paths.start": "Start learning",
  "paths.upNext": "Up next",
  "paths.completed": "All lessons complete",
  "paths.reset": "Reset progress",
  "paths.resetConfirm": "Reset all progress on this path? This cannot be undone.",

  "lesson.back": "Back to path",
  "lesson.complete": "Mark complete",
  "lesson.completed": "Lesson complete",
  "lesson.openLab": "Open lab",
  "lesson.backToPath": "Back to lesson",
  "lesson.prev": "Previous",
  "lesson.next": "Next",

  "toolbar.addPc": "Add PC",
  "toolbar.addSwitch": "Add Switch",
  "toolbar.addRouter": "Add Router",
  "toolbar.addFirewall": "Add Firewall",
  "toolbar.addAp": "Add AP",
  "toolbar.addServer": "Add Server",
  "toolbar.addCloud": "Add Cloud",
  "toolbar.addLaptop": "Add Laptop",
} satisfies Record<string, string>;

/** The key contract every translation dictionary must satisfy. */
export type TKey = keyof typeof en;

/**
 * The available language dictionaries, keyed by language code. `en` and `id`
 * ship now; each registered entry appears in the picker automatically (the
 * picker lists `Object.keys(dictionaries)`). Exported as part of the
 * Learning Paths contract surface alongside `t` / `TKey` / `useLang`.
 */
export const dictionaries: Record<string, Record<string, string>> = { en, id };

/**
 * The picker's display names, keyed by language code — each language shown
 * in its OWN name (a language picker lists the target language's
 * endonym, not the reader's). The picker falls back to the code itself for
 * a dictionary without an entry here.
 */
export const nativeNames: Record<string, string> = {
  en: "English",
  id: "Bahasa Indonesia",
};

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
