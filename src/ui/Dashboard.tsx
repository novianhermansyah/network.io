/**
 * The dashboard home (mockup option A, `docs/design/app-shell-v3.html`):
 * greeting, Continue-learning card, the two progress stat cards, the
 * "Your paths" empty state, a guest sign-in nudge, and the guest-import
 * prompt card — the ONE explicit consent bridge between buckets
 * (Review Focus 1). The Learning Paths project fills the continue card and
 * the paths list later; this screen stays a thin composition over the
 * progress service and the pinned selectors in `progressSelectors.ts`.
 */
import { useEffect, useReducer, useState, type CSSProperties } from "react";
import { useStore } from "zustand";
import { t } from "../i18n";
import { authAvailable, onAuthStateChange } from "../services/auth";
import {
  getGuestMap,
  importGuest,
  loadProgress,
  onGuestImportOffer,
} from "../services/progress";
import {
  activeAccountKey,
  selectStats,
  shouldShowImportPrompt,
} from "./progressSelectors";
import { viewStore } from "./viewState";

/**
 * Latch for the guest-import offer. `notifySignIn` fires the offer ONCE per
 * sign-in — possibly BEFORE this component mounts (sign-in happens on the
 * welcome screen; the same auth dispatch flips the view to `home` and fires
 * the offer). This module-level subscription registers at import time —
 * before any auth event can run — so the offer is never lost to that mount
 * race. A fresh offer per sign-in re-arms the prompt (even after a prior
 * answer); "Yes"/"No" dismiss it for the rest of the sign-in.
 */
let importOffer: { offered: boolean; dismissed: boolean } = {
  offered: false,
  dismissed: false,
};
const importOfferListeners = new Set<() => void>();

onGuestImportOffer(() => {
  importOffer = { offered: true, dismissed: false };
  for (const listener of importOfferListeners) listener();
});

const styles: Record<string, CSSProperties> = {
  root: {
    flex: 1,
    overflowY: "auto",
    padding: "20px",
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    width: "100%",
    maxWidth: "860px",
    margin: "0 auto",
  },
  greeting: {
    margin: "0",
    fontSize: "18px",
    fontWeight: 800,
    color: "var(--text)",
  },
  card: {
    background: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    padding: "12px",
  },
  // Hero card: the mockup's Continue-learning gradient (same treatment as
  // LoginScreen's brand panel — mockup literals, not theme tokens).
  hero: {
    background: "linear-gradient(120deg, #12274a, #1d3c72)",
    border: "1px solid #2b4a75",
    borderRadius: "var(--radius-md)",
    padding: "14px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    flexWrap: "wrap",
  },
  sectionLabel: {
    margin: "0",
    fontSize: "11px",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    color: "var(--text-mute)",
  },
  heroTitle: {
    margin: "4px 0 0",
    fontSize: "14px",
    fontWeight: 700,
    color: "var(--text)",
  },
  heroNote: {
    margin: "4px 0 0",
    fontSize: "12px",
    color: "var(--text-dim)",
  },
  statRow: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
  },
  statCard: {
    flex: "1 1 160px",
    background: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    padding: "12px",
  },
  statLabel: {
    margin: "0",
    fontSize: "11px",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    color: "var(--text-mute)",
  },
  statValue: {
    margin: "4px 0 0",
    fontSize: "20px",
    fontWeight: 800,
    color: "var(--text)",
  },
  pathsSection: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  emptyNote: {
    margin: "0",
    fontSize: "13px",
    color: "var(--text-mute)",
  },
  nudgeNote: {
    margin: "0",
    fontSize: "13px",
    color: "var(--text-dim)",
  },
  promptCard: {
    background: "var(--panel)",
    border: "1px solid var(--accent)",
    borderRadius: "var(--radius-md)",
    padding: "12px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    flexWrap: "wrap",
  },
  promptText: {
    margin: "0",
    fontSize: "13px",
    fontWeight: 600,
    color: "var(--text)",
  },
  promptActions: {
    display: "flex",
    gap: "8px",
  },
  primaryButton: {
    background: "var(--accent)",
    color: "var(--text)",
    border: "none",
    borderRadius: "var(--radius-sm)",
    padding: "6px 14px",
    fontSize: "12px",
    fontWeight: 700,
    cursor: "pointer",
  },
  button: {
    background: "transparent",
    color: "var(--text-dim)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "6px 14px",
    fontSize: "12px",
    cursor: "pointer",
  },
};

/**
 * The dashboard home. Reads the view store and the progress service
 * directly; the shell's language subscription re-renders it on switch.
 */
export function Dashboard() {
  const user = useStore(viewStore, (s) => s.user);
  const guestAck = useStore(viewStore, (s) => s.guestAck);
  // The supabase account key from auth state (null until it resolves or when
  // signed out) — the stats bucket and the import target both derive from it.
  const [userKey, setUserKey] = useState<string | null>(null);
  useEffect(() => onAuthStateChange((u) => setUserKey(u?.key ?? null)), []);
  // Mirrors the module-level import-offer latch into a re-render.
  const [, forceRender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    importOfferListeners.add(forceRender);
    return () => {
      importOfferListeners.delete(forceRender);
    };
  }, []);

  // Review Focus 1: while an account is active the dashboard reads the
  // ACCOUNT bucket — never the guest one (a still-arriving auth key reads
  // the inert '' bucket). Signed out, `activeAccountKey(null)` pins the
  // reserved guest bucket.
  const statsKey =
    user !== null && userKey === null ? "" : activeAccountKey(userKey);
  const stats = selectStats(loadProgress(statsKey));

  // The prompt gate: real guest DATA + a pending offer on a signed-in account
  // (`guestAck` is deliberately NOT a gate — see progressSelectors).
  const showImportPrompt = shouldShowImportPrompt({
    offered: importOffer.offered,
    dismissed: importOffer.dismissed,
    user,
    guestMap: getGuestMap(),
    guestAck,
  });

  const onImportYes = () => {
    // The ONE consent bridge: union the guest bucket into the account.
    // `activeAccountKey(userKey)` targets the signed-in account; a key that
    // has not resolved yet falls back to the guest bucket itself — a no-op
    // union, never a cross-account mix.
    importGuest(activeAccountKey(userKey));
    importOffer = { ...importOffer, dismissed: true };
    forceRender();
  };

  const onImportNo = () => {
    importOffer = { ...importOffer, dismissed: true };
    forceRender();
  };

  const onContinue = () => {
    viewStore.getState().setView("paths");
  };

  return (
    <div style={styles.root}>
      <div style={styles.column}>
        <h1 style={styles.greeting}>
          {user !== null
            ? `${t("home.greeting")} ${user.name}`
            : t("home.welcome")}
        </h1>

        {/* Guest-import prompt: the ONLY bridge between buckets. */}
        {showImportPrompt && (
          <div
            style={styles.promptCard}
            role="group"
            aria-label={t("home.importPrompt")}
          >
            <p style={styles.promptText}>{t("home.importPrompt")}</p>
            <div style={styles.promptActions}>
              <button type="button" style={styles.primaryButton} onClick={onImportYes}>
                {t("home.importYes")}
              </button>
              <button type="button" style={styles.button} onClick={onImportNo}>
                {t("home.importNo")}
              </button>
            </div>
          </div>
        )}

        {/* Continue-learning card — placeholder until the Learning Paths
            project fills it; the CTA routes to the paths view. */}
        <div style={styles.hero}>
          <div>
            <h2 style={styles.sectionLabel}>{t("home.continue")}</h2>
            <p style={styles.heroNote}>{t("shell.comingSoon")}</p>
          </div>
          <button type="button" style={styles.primaryButton} onClick={onContinue}>
            {t("home.continueCta")}
          </button>
        </div>

        {/* The two progress stat cards over the active account's bucket. */}
        <div style={styles.statRow}>
          <div style={styles.statCard}>
            <p style={styles.statLabel}>{t("home.lessonsDone")}</p>
            <p style={styles.statValue}>{stats.lessonsDone}</p>
          </div>
          <div style={styles.statCard}>
            <p style={styles.statLabel}>{t("home.labsPassed")}</p>
            <p style={styles.statValue}>{stats.labsPassed}</p>
          </div>
        </div>

        {/* Your paths — empty state until the Learning Paths project. */}
        <section style={styles.pathsSection} aria-label={t("home.yourPaths")}>
          <h2 style={styles.sectionLabel}>{t("home.yourPaths")}</h2>
          <div style={styles.card}>
            <p style={styles.emptyNote}>{t("home.noPaths")}</p>
          </div>
        </section>

        {/* Guest nudge — only for guests, and only when sign-in exists
            (guest-only mode hides auth affordances entirely). */}
        {user === null && authAvailable && (
          <div style={styles.card}>
            <p style={styles.nudgeNote}>{t("home.guestNudge")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
