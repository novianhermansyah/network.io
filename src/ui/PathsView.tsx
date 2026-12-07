/**
 * Learning-path catalog and detail view.
 *
 * Content comes from the locale-aware path loader. Progress is read from the
 * active account bucket and reduced by pure path selectors. The component
 * keeps only navigation/accordion UI state; completion writes remain in the
 * progress service/completion bridge.
 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useStore } from "zustand";
import { loadPaths } from "../paths/loader";
import type { PathDoc } from "../paths/schema";
import {
  pathBadgeCounts,
  pathLabIds,
  pathStats,
  selectLessonDone,
  continueTarget,
} from "./pathProgress";
import { loadProgress, resetPath } from "../services/progress";
import { activeAccountKey } from "./progressSelectors";
import { onAuthStateChange } from "../services/auth";
import { t, useLang } from "../i18n";
import { viewStore } from "./viewState";

const styles: Record<string, CSSProperties> = {
  root: { flex: 1, overflowY: "auto", padding: "20px" },
  column: { width: "100%", maxWidth: "920px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "12px" },
  sectionLabel: { margin: 0, fontSize: "11px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--text-mute)" },
  hero: { background: "linear-gradient(120deg, #12274a, #1d3c72)", border: "1px solid #2b4a75", borderRadius: "var(--radius-md)", padding: "16px", display: "flex", flexDirection: "column", gap: "10px" },
  heroTitle: { margin: 0, fontSize: "20px", fontWeight: 800, color: "var(--text)" },
  subtitle: { margin: 0, color: "var(--text-dim)", fontSize: "12px" },
  description: { margin: 0, color: "var(--text-dim)", fontSize: "13px", lineHeight: 1.5 },
  badges: { display: "flex", gap: "6px", flexWrap: "wrap" },
  badge: { background: "rgba(77,163,255,0.15)", color: "#8fb6f2", borderRadius: "99px", padding: "4px 8px", fontSize: "11px" },
  actions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  primary: { background: "#2563eb", color: "#fff", border: "1px solid #2563eb", borderRadius: "var(--radius-sm)", padding: "7px 11px", fontSize: "12px", fontWeight: 700, cursor: "pointer" },
  secondary: { background: "transparent", color: "#a9c6ef", border: "1px solid #2b4a75", borderRadius: "var(--radius-sm)", padding: "7px 11px", fontSize: "12px", cursor: "pointer" },
  progressCard: { background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: "12px", display: "flex", flexDirection: "column", gap: "7px" },
  progressRow: { display: "flex", justifyContent: "space-between", gap: "8px", color: "var(--text-dim)", fontSize: "12px" },
  progressTrack: { height: "7px", borderRadius: "99px", background: "var(--bg)", overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: "99px", background: "#2563eb" },
  list: { display: "flex", flexDirection: "column", gap: "7px" },
  listCard: { background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: "11px", display: "flex", alignItems: "center", gap: "10px" },
  icon: { width: "30px", height: "30px", borderRadius: "7px", background: "#1d3c72", color: "#8fb6f2", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11px", fontWeight: 800, flexShrink: 0 },
  listInfo: { flex: 1, minWidth: 0 },
  listTitle: { margin: 0, color: "var(--text)", fontSize: "13px", fontWeight: 700 },
  listMeta: { margin: "3px 0 0", color: "var(--text-mute)", fontSize: "11px" },
  linkButton: { background: "transparent", border: "none", color: "#4da3ff", cursor: "pointer", fontSize: "12px", whiteSpace: "nowrap" },
  course: { background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", overflow: "hidden" },
  courseButton: { width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", background: "transparent", border: "none", color: "var(--text)", padding: "12px", cursor: "pointer", textAlign: "left" },
  courseTitle: { fontSize: "13px", fontWeight: 700 },
  lessons: { borderTop: "1px solid var(--border)" },
  lessonButton: { width: "100%", display: "flex", alignItems: "center", gap: "9px", background: "transparent", border: "none", borderBottom: "1px solid var(--border)", color: "var(--text-dim)", padding: "10px 12px", cursor: "pointer", textAlign: "left", fontSize: "12px" },
  lessonIcon: { width: "18px", color: "var(--text-mute)", textAlign: "center" },
  done: { color: "#57d38c", fontWeight: 700 },
  reset: { alignSelf: "flex-start", background: "transparent", border: "none", color: "var(--text-mute)", cursor: "pointer", fontSize: "11px", textDecoration: "underline" },
};

/**
 * The active account's progress bucket key: the supabase user key when signed
 * in, the reserved guest key otherwise (the same contract the Dashboard uses).
 * Resolves async from auth state, so the first read may be the guest bucket
 * until the key arrives — mirroring `Dashboard`'s `statsKey`.
 */
function useActiveAccountKey(): string {
  const [userKey, setUserKey] = useState<string | null>(null);
  useEffect(() => onAuthStateChange((u) => setUserKey(u?.key ?? null)), []);
  return activeAccountKey(userKey);
}

function initial(path: PathDoc): string {
  const words = path.title.split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase();
}

function PathDetail({ path, onBack, accountKey }: { path: PathDoc; onBack: () => void; accountKey: string }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(
    Object.fromEntries(path.courses.map((course, index) => [course.id, index === 0])),
  );
  const [confirmReset, setConfirmReset] = useState(false);
  const [, force] = useState(0);
  const map = loadProgress(accountKey);
  const lessonIds = path.courses.flatMap((course) => course.lessons.map((lesson) => lesson.id));
  const done = selectLessonDone(map, path.id, lessonIds);
  const stats = pathStats(path, done);
  const badges = pathBadgeCounts(path);
  const next = continueTarget(path, done);
  const nextTitle = next
    ? path.courses.find((course) => course.id === next.courseId)?.lessons.find((lesson) => lesson.id === next.lessonId)?.title
    : undefined;

  const markContinue = () => {
    if (!next) return;
    // LessonView is Task 9. Until then, keep the path detail open and expand
    // the target course so the user can continue from the exact row.
    setExpanded((current) => ({ ...current, [next.courseId]: true }));
  };

  const doReset = () => {
    resetPath(accountKey, path.id, pathLabIds(path));
    setConfirmReset(false);
    force((value) => value + 1);
  };

  return (
    <div style={styles.column}>
      <button type="button" style={styles.linkButton} onClick={onBack}>← {t("lesson.back")}</button>
      <section style={styles.hero}>
        <p style={styles.sectionLabel}>{t("paths.heroLabel")}</p>
        <h1 style={styles.heroTitle}>{path.title}</h1>
        {path.subtitle && <p style={styles.subtitle}>{path.subtitle}</p>}
        <div style={styles.badges}>
          <span style={styles.badge}>{badges.lessons} {t("paths.badgeLessons")}</span>
          <span style={styles.badge}>{badges.courses} {t("paths.badgeCourses")}</span>
          <span style={styles.badge}>{badges.labs} {t("paths.badgeLabs")}</span>
        </div>
        <p style={styles.description}>{path.description}</p>
        <div style={styles.actions}>
          <button type="button" style={styles.primary} onClick={markContinue}>
            {next ? t("paths.continue") : t("paths.completed")}
          </button>
        </div>
      </section>

      <section style={styles.progressCard} aria-label={t("paths.progress")}>
        <div style={styles.progressRow}>
          <strong>{t("paths.progress")}</strong>
          <span>{stats.lessonsDone} / {stats.lessonsTotal} {t("paths.badgeLessons")} · {stats.percent}%</span>
        </div>
        <div style={styles.progressTrack} role="progressbar" aria-valuenow={stats.percent} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ ...styles.progressFill, width: `${stats.percent}%` }} />
        </div>
        {nextTitle && <span style={styles.listMeta}>{t("paths.upNext")}: {nextTitle}</span>}
      </section>

      <p style={styles.sectionLabel}>{t("paths.courses")}</p>
      <div style={styles.list}>
        {path.courses.map((course) => (
          <section key={course.id} style={styles.course}>
            <button type="button" style={styles.courseButton} onClick={() => setExpanded((current) => ({ ...current, [course.id]: !current[course.id] }))} aria-expanded={expanded[course.id]}>
              <span style={styles.courseTitle}>{course.title}</span>
              <span style={styles.listMeta}>{course.lessons.filter((lesson) => done[lesson.id]).length}/{course.lessons.length} {expanded[course.id] ? "▴" : "▾"}</span>
            </button>
            {expanded[course.id] && (
              <div style={styles.lessons}>
                {course.lessons.map((lesson) => (
                  <button
                    key={lesson.id}
                    type="button"
                    style={{ ...styles.lessonButton, ...(done[lesson.id] ? styles.done : {}) }}
                    onClick={() =>
                      viewStore.getState().setLessonRoute({
                        pathId: path.id,
                        courseId: course.id,
                        lessonId: lesson.id,
                      })
                    }
                  >
                    <span style={styles.lessonIcon}>{lesson.type === "lab" ? "◆" : "○"}</span>
                    <span style={{ flex: 1 }}>{lesson.title}</span>
                    {done[lesson.id] && <span aria-label={t("lesson.completed")}>✓</span>}
                  </button>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
      {confirmReset ? (
        <div style={styles.actions}>
          <span style={styles.listMeta}>{t("paths.resetConfirm")}</span>
          <button type="button" style={styles.secondary} onClick={doReset}> {t("paths.reset")} </button>
          <button type="button" style={styles.linkButton} onClick={() => setConfirmReset(false)}>Cancel</button>
        </div>
      ) : (
        <button type="button" style={styles.reset} onClick={() => setConfirmReset(true)}>{t("paths.reset")}</button>
      )}
    </div>
  );
}

export function PathsView() {
  const lang = useStore(useLang, (state) => state.lang);
  const accountKey = useActiveAccountKey();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const paths = useMemo(() => loadPaths(lang), [lang]);
  const selected = selectedId ? paths.find((path) => path.id === selectedId) ?? null : null;

  if (selected)
    return (
      <div style={styles.root}>
        <PathDetail path={selected} accountKey={accountKey} onBack={() => setSelectedId(null)} />
      </div>
    );
  if (paths.length === 0)
    return (
      <div style={styles.root}>
        <div style={styles.column}>
          <p>{t("paths.empty")}</p>
        </div>
      </div>
    );

  const cards = paths.map((path) => {
    const lessonIds = path.courses.flatMap((course) => course.lessons.map((lesson) => lesson.id));
    const done = selectLessonDone(loadProgress(accountKey), path.id, lessonIds);
    return { path, stats: pathStats(path, done) };
  });
  const featured = cards[0];

  return (
    <div style={styles.root}>
      <div style={styles.column}>
        <section style={styles.hero}>
          <p style={styles.sectionLabel}>{t("paths.heroLabel")}</p>
          <h1 style={styles.heroTitle}>{featured.path.title}</h1>
          {featured.path.subtitle && <p style={styles.subtitle}>{featured.path.subtitle}</p>}
          <div style={styles.badges}>
            <span style={styles.badge}>{pathBadgeCounts(featured.path).lessons} {t("paths.badgeLessons")}</span>
            <span style={styles.badge}>{pathBadgeCounts(featured.path).courses} {t("paths.badgeCourses")}</span>
            <span style={styles.badge}>{pathBadgeCounts(featured.path).labs} {t("paths.badgeLabs")}</span>
          </div>
          <div style={styles.actions}>
            <button type="button" style={styles.primary} onClick={() => setSelectedId(featured.path.id)}>{featured.stats.lessonsDone > 0 ? t("paths.continue") : t("paths.start")}</button>
          </div>
        </section>
        <p style={styles.sectionLabel}>{t("paths.allPaths")}</p>
        <div style={styles.list}>
          {cards.map(({ path, stats }) => (
            <div key={path.id} style={styles.listCard}>
              <div style={styles.icon}>{initial(path)}</div>
              <div style={styles.listInfo}>
                <p style={styles.listTitle}>{path.title}</p>
                <p style={styles.listMeta}>{stats.lessonsTotal} {t("paths.badgeLessons")} · {stats.percent}%</p>
              </div>
              <button type="button" style={styles.linkButton} onClick={() => setSelectedId(path.id)}>
                {stats.lessonsDone > 0 ? t("paths.continue") : t("paths.start")} →
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
