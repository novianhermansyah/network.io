/**
 * App-level view routing state: which screen the shell shows, plus the
 * guest/user flags that decide the initial view (Task 3's LoginScreen and
 * Task 5's guest flow set these). A vanilla zustand store, same seam as
 * `topologyStore` — components bind with `useStore(viewStore, selector)`.
 */
import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

/** The screens the shell can route to. */
export type View = "welcome" | "home" | "paths" | "labs" | "sandbox";

/** The lesson currently open from the learning-path detail view. */
export interface LessonRoute {
  pathId: string;
  courseId: string;
  lessonId: string;
}

/** A signed-in user as the shell tracks them. */
export interface User {
  name: string;
  email: string;
}

export interface ViewState {
  /** The active view. */
  view: View;
  setView(v: View): void;
  /** The lesson route when the paths view is showing a lesson. */
  lessonRoute: LessonRoute | null;
  setLessonRoute(route: LessonRoute | null): void;
  /** True once the guest flow has been acknowledged (Task 5). */
  guestAck: boolean;
  acknowledgeGuest(): void;
  /** The signed-in user, or null for a guest. */
  user: User | null;
  setUser(u: User | null): void;
  /**
   * True while the password-recovery "set new password" panel is showing
   * (Supabase's `PASSWORD_RECOVERY` event arms it; a successful update clears
   * it). Additive — overlays the active view until cleared.
   */
  recoveryMode: boolean;
  setRecoveryMode(v: boolean): void;
}

/** A zustand store holding the app-level view state and its actions. */
export type ViewStateStore = StoreApi<ViewState>;

/**
 * The view a fresh app session starts on: the welcome screen until a
 * guest has been acknowledged or a user has signed in, then home.
 * Pure helper so tests can exercise the rule without a live store.
 */
export function initialView(state: { user: User | null; guestAck: boolean }): View {
  return state.user === null && !state.guestAck ? "welcome" : "home";
}

/**
 * Create a view store. `seed` optionally pre-sets `user`/`guestAck` (e.g.
 * restored from a previous session); `view` always starts at
 * `initialView(...)`.
 */
export function createViewStateStore(
  seed?: { user?: User | null; guestAck?: boolean },
): ViewStateStore {
  const user = seed?.user ?? null;
  const guestAck = seed?.guestAck ?? false;
  return createStore<ViewState>()((set) => ({
    view: initialView({ user, guestAck }),
    setView: (v) => set({ view: v }),
    lessonRoute: null,
    setLessonRoute: (route) => set({ lessonRoute: route }),
    guestAck,
    acknowledgeGuest: () => set({ guestAck: true }),
    user,
    setUser: (u) => set({ user: u }),
    recoveryMode: false,
    setRecoveryMode: (v) => set({ recoveryMode: v }),
  }));
}

/**
 * The app-wide view store. Starts on `welcome` (no user, no ack) until
 * Task 3/5 sign the user in or acknowledge the guest flow.
 */
export const viewStore: ViewStateStore = createViewStateStore();
