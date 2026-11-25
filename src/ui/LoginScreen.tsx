/**
 * The welcome/login screen: the validated B1 Navy Dark split composition
 * (`docs/design/split-dark-v2.html`) — left branding panel (logo, tagline,
 * badges) + right form panel. The form offers email/password sign-in (with a
 * sign-up toggle), "Sign in with Google", "Forgot password?" (Supabase's
 * recovery email), and "Continue as guest".
 *
 * Guest mode (Review Focus 3): when `authAvailable` is false the form and
 * Google button are NOT rendered at all — only the "Continue as guest" action
 * and one line explaining that sign-in is not configured. Zero external calls.
 *
 * This module also owns the remembered-entry flag (spec: "welcome once, then
 * dashboard"): set when the user enters the app (guest continue or sign-in),
 * cleared on sign-out. `App` hydrates from it at boot, before first render.
 */
import { useState, type CSSProperties, type FormEvent } from "react";
import { t } from "../i18n";
import { authAvailable, resetPassword, signInEmail, signInWithGoogle, signUpEmail, updatePassword } from "../services/auth";
import { viewStore, type ViewStateStore } from "./viewState";

/**
 * The remembered-entry flag key. `'1'` = the user has entered the app (as a
 * guest or signed in) and subsequent boots skip the welcome screen.
 */
const REMEMBERED_KEY = "netwelcome";

/** Whether the user has entered the app before (spec: skip welcome on reload). */
export function readRememberedEntry(): boolean {
  try {
    return (globalThis.localStorage?.[REMEMBERED_KEY] ?? "") === "1";
  } catch {
    return false;
  }
}

/** Set the remembered-entry flag. */
export function setRememberedEntry(entered: boolean): void {
  try {
    const ls = globalThis.localStorage;
    if (ls) ls[REMEMBERED_KEY] = entered ? "1" : "";
  } catch {
    /* storage unavailable (private mode / node) — skip persistence */
  }
}

/**
 * Boot hydration: with the remembered flag set, skip the welcome screen —
 * acknowledge the guest flow and start on the dashboard (`initialView`'s
 * pinned rule). `App` calls this at module load, before first render, so a
 * returning user never sees the welcome screen flash. The store is injectable
 * for tests.
 */
export function hydrateRememberedEntry(store: ViewStateStore = viewStore): void {
  if (!readRememberedEntry()) return;
  store.getState().acknowledgeGuest();
  store.getState().setView("home");
}

const styles: Record<string, CSSProperties> = {
  root: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "24px",
  },
  card: {
    display: "flex",
    flexWrap: "wrap",
    width: "100%",
    maxWidth: "760px",
    minHeight: "400px",
    borderRadius: "var(--radius-md)",
    border: "1px solid var(--border)",
    overflow: "hidden",
  },
  brand: {
    position: "relative",
    flex: "1.1 1 280px",
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    padding: "28px",
    background: "linear-gradient(160deg, #0b1c3d, #123a76 55%, #1d65c9)",
    overflow: "hidden",
  },
  brandGlow: {
    position: "absolute",
    inset: 0,
    background:
      "radial-gradient(circle at 80% 20%, rgba(96,165,250,0.35), transparent 45%)",
    pointerEvents: "none",
  },
  logo: {
    position: "relative",
    color: "#fff",
    fontWeight: 800,
    fontSize: "15px",
  },
  brandFoot: { position: "relative" },
  tagline: {
    color: "#e0edff",
    fontWeight: 700,
    fontSize: "17px",
    lineHeight: 1.5,
  },
  badges: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    marginTop: "12px",
  },
  badge: {
    background: "rgba(255,255,255,0.14)",
    color: "#a9c6ef",
    borderRadius: "99px",
    padding: "4px 10px",
    fontSize: "11px",
  },
  form: {
    flex: "1 1 280px",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    padding: "28px",
    background: "var(--bg)",
  },
  title: {
    margin: "0 0 16px",
    fontSize: "18px",
    fontWeight: 800,
    color: "var(--text)",
  },
  input: {
    display: "block",
    width: "100%",
    boxSizing: "border-box",
    background: "var(--panel)",
    border: "1px solid var(--border)",
    color: "var(--text)",
    borderRadius: "var(--radius-sm)",
    padding: "10px 12px",
    fontSize: "13px",
    marginBottom: "10px",
  },
  primaryButton: {
    display: "block",
    width: "100%",
    boxSizing: "border-box",
    background: "var(--accent)",
    color: "var(--text)",
    border: "none",
    borderRadius: "var(--radius-sm)",
    padding: "10px 12px",
    fontSize: "13px",
    fontWeight: 700,
    cursor: "pointer",
  },
  googleButton: {
    display: "flex",
    width: "100%",
    boxSizing: "border-box",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    background: "var(--panel)",
    border: "1px solid var(--border)",
    color: "var(--text)",
    borderRadius: "var(--radius-sm)",
    padding: "10px 12px",
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer",
    marginTop: "8px",
  },
  googleGlyph: {
    fontWeight: 800,
  },
  linkRow: {
    display: "flex",
    justifyContent: "space-between",
    marginTop: "12px",
  },
  link: {
    background: "transparent",
    border: "none",
    padding: 0,
    color: "var(--accent)",
    fontSize: "12px",
    cursor: "pointer",
  },
  linkMuted: {
    background: "transparent",
    border: "none",
    padding: 0,
    color: "var(--text-mute)",
    fontSize: "12px",
    cursor: "pointer",
  },
  toggleRow: {
    marginTop: "14px",
    fontSize: "12px",
    color: "var(--text-mute)",
    display: "flex",
    gap: "6px",
    alignItems: "baseline",
  },
  error: {
    marginTop: "12px",
    fontSize: "12px",
    // No error token in theme.css yet; soft red on --bg.
    color: "#f87171",
  },
  info: {
    marginTop: "12px",
    fontSize: "12px",
    color: "var(--text-dim)",
  },
  notice: {
    margin: "0 0 16px",
    fontSize: "13px",
    lineHeight: 1.6,
    color: "var(--text-mute)",
  },
};

const BADGE_KEYS = ["auth.badgeLabs", "auth.badgePaths", "auth.badgeFeedback"] as const;

/**
 * The B1 left branding panel (logo, tagline, badges) shared by the welcome
 * screen and the set-new-password panel — visual only, no auth UI.
 */
function BrandPanel() {
  return (
    <div style={styles.brand}>
      <div style={styles.brandGlow} />
      <div style={styles.logo}>⬡ Network.io</div>
      <div style={styles.brandFoot}>
        <div style={styles.tagline}>{t("auth.tagline")}</div>
        <div style={styles.badges}>
          {BADGE_KEYS.map((key) => (
            <span key={key} style={styles.badge}>
              {t(key)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * The welcome/login screen. Reads the view store directly (its handlers only
 * touch the pinned `acknowledgeGuest` / `setView` actions); the shell's
 * language subscription re-renders it on switch.
 */
export function LoginScreen() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  /** Enter the app as a guest: remember the entry, ack, land on the dashboard. */
  const onGuest = () => {
    setRememberedEntry(true);
    viewStore.getState().acknowledgeGuest();
    viewStore.getState().setView("home");
  };

  const onEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    try {
      if (mode === "signup") {
        await signUpEmail(email, password);
        // With auto-confirm a session arrives and onAuthChange routes onward.
        setInfo(t("auth.checkEmail"));
      } else {
        await signInEmail(email, password);
        // onAuthChange (wired in App) sets the user and routes onward.
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.error"));
    }
  };

  const onGoogle = async () => {
    setError(null);
    setInfo(null);
    try {
      await signInWithGoogle();
      // Leaves the page for the OAuth redirect; onAuthChange handles the return.
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.error"));
    }
  };

  const onForgot = async () => {
    setError(null);
    setInfo(null);
    const address = email.trim();
    if (!address) {
      setError(t("auth.emailRequired"));
      return;
    }
    try {
      await resetPassword(address);
      setInfo(t("auth.resetSent"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.error"));
    }
  };

  return (
    <div style={styles.root}>
      <div style={styles.card}>
        {/* Left brand panel (visual spec B1) — branding only, no auth UI. */}
        <BrandPanel />

        {/* Right form panel. */}
        <div style={styles.form}>
          {authAvailable ? (
            <form onSubmit={onEmailSubmit} aria-label={t("auth.signIn")}>
              <h1 style={styles.title}>
                {mode === "signin" ? t("auth.signIn") : t("auth.signUp")}
              </h1>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t("auth.email")}
                aria-label={t("auth.email")}
                autoComplete="email"
                style={styles.input}
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("auth.password")}
                aria-label={t("auth.password")}
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                style={styles.input}
              />
              <button type="submit" style={styles.primaryButton}>
                {mode === "signin" ? t("auth.signIn") : t("auth.signUp")}
              </button>
              <button type="button" style={styles.googleButton} onClick={onGoogle}>
                <span style={styles.googleGlyph}>G</span>
                {t("auth.google")}
              </button>
              <div style={styles.linkRow}>
                <button type="button" style={styles.link} onClick={onForgot}>
                  {t("auth.forgotPassword")}
                </button>
                <button type="button" style={styles.linkMuted} onClick={onGuest}>
                  {t("auth.continueAsGuest")}
                </button>
              </div>
              <div style={styles.toggleRow}>
                <span>
                  {mode === "signin" ? t("auth.noAccount") : t("auth.haveAccount")}
                </span>
                <button
                  type="button"
                  style={styles.link}
                  onClick={() => {
                    setMode(mode === "signin" ? "signup" : "signin");
                    setError(null);
                    setInfo(null);
                  }}
                >
                  {mode === "signin" ? t("auth.signUp") : t("auth.signIn")}
                </button>
              </div>
              {error !== null && <div style={styles.error}>{error}</div>}
              {info !== null && <div style={styles.info}>{info}</div>}
            </form>
          ) : (
            <>
              {/* Guest-only fallback (Review Focus 3): NO form, NO Google. */}
              <p style={styles.notice}>{t("auth.notConfigured")}</p>
              <button type="button" style={styles.primaryButton} onClick={onGuest}>
                {t("auth.continueAsGuest")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The set-new-password panel shown while `viewStore.recoveryMode` is active —
 * i.e. after Supabase emits `PASSWORD_RECOVERY` (the emailed recovery link
 * signs the user into a recovery session). Presents password + confirm fields;
 * on submit it calls `updatePassword` and, on success, clears recovery mode and
 * routes to the dashboard (the user is signed in).
 */
export function PasswordRecovery() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!password) {
      setError(t("auth.passwordRequired"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    try {
      await updatePassword(password);
      // Recovery complete: clear the overlay and land on the dashboard.
      viewStore.getState().setRecoveryMode(false);
      viewStore.getState().setView("home");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.error"));
    }
  };

  return (
    <div style={styles.root}>
      <div style={styles.card}>
        <BrandPanel />
        <div style={styles.form}>
          <form onSubmit={onSubmit} aria-label={t("auth.newPassword")}>
            <h1 style={styles.title}>{t("auth.newPassword")}</h1>
            <p style={styles.notice}>{t("auth.newPasswordHint")}</p>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("auth.newPassword")}
              aria-label={t("auth.newPassword")}
              autoComplete="new-password"
              style={styles.input}
            />
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder={t("auth.confirmPassword")}
              aria-label={t("auth.confirmPassword")}
              autoComplete="new-password"
              style={styles.input}
            />
            <button type="submit" style={styles.primaryButton}>
              {t("auth.savePassword")}
            </button>
            {error !== null && <div style={styles.error}>{error}</div>}
          </form>
        </div>
      </div>
    </div>
  );
}
