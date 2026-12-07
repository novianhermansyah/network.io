/**
 * Reader for one learning-path lesson.
 *
 * Text lessons render markdown-lite prose and can be completed directly.
 * Lab lessons render their optional introduction and hand the referenced lab
 * to the existing topology workspace with a LessonBinding; the topology store
 * then completes the lesson when all lab objectives pass.
 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useStore } from "zustand";
import { getLab } from "../lab/samples";
import { getPath } from "../paths/loader";
import type { PathDoc, PathLesson } from "../paths/schema";
import { renderMarkdownLiteToReact } from "./markdownLite";
import { activeAccountKey } from "./progressSelectors";
import { selectLessonDone } from "./pathProgress";
import { loadProgress, recordCompletion } from "../services/progress";
import { onAuthStateChange } from "../services/auth";
import { defaultStore } from "./state/topologyStore";
import { t, useLang } from "../i18n";
import { viewStore, type LessonRoute } from "./viewState";

const styles: Record<string, CSSProperties> = {
  root: { flex: 1, overflowY: "auto", padding: "20px" },
  column: { width: "100%", maxWidth: "820px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "12px" },
  back: { alignSelf: "flex-start", background: "transparent", border: "none", color: "#4da3ff", cursor: "pointer", padding: 0, fontSize: "12px" },
  breadcrumb: { margin: 0, color: "var(--text-mute)", fontSize: "11px" },
  card: { background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: "16px" },
  title: { margin: "0 0 5px", color: "var(--text)", fontSize: "20px", fontWeight: 800 },
  type: { margin: 0, color: "var(--text-mute)", fontSize: "11px", textTransform: "uppercase", letterSpacing: "0.08em" },
  body: { color: "var(--text-dim)", fontSize: "14px", lineHeight: 1.6 },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
  primary: { background: "#2563eb", color: "#fff", border: "1px solid #2563eb", borderRadius: "var(--radius-sm)", padding: "7px 11px", fontSize: "12px", fontWeight: 700, cursor: "pointer" },
  secondary: { background: "transparent", color: "var(--text-dim)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "7px 11px", fontSize: "12px", cursor: "pointer" },
  complete: { color: "var(--ok)", fontSize: "12px", fontWeight: 700 },
  nav: { display: "flex", justifyContent: "space-between", gap: "8px", borderTop: "1px solid var(--border)", paddingTop: "12px" },
};

interface LessonViewProps {
  path: PathDoc;
  route: LessonRoute;
}

interface LessonEntry {
  courseId: string;
  courseTitle: string;
  lesson: PathLesson;
}

function flattenLessons(path: PathDoc): LessonEntry[] {
  return path.courses.flatMap((course) =>
    course.lessons.map((lesson) => ({ courseId: course.id, courseTitle: course.title, lesson })),
  );
}

function useActiveAccountKey(): string {
  const [userKey, setUserKey] = useState<string | null>(null);
  useEffect(() => onAuthStateChange((user) => setUserKey(user?.key ?? null)), []);
  return activeAccountKey(userKey);
}

export function LessonView({ path, route }: LessonViewProps) {
  const lang = useStore(useLang, (state) => state.lang);
  const accountKey = useActiveAccountKey();
  const [, force] = useState(0);
  const entries = useMemo(() => flattenLessons(path), [path]);
  const index = entries.findIndex((entry) => entry.lesson.id === route.lessonId);
  const entry = entries[index];

  if (!entry) {
    return (
      <div style={styles.root}>
        <div style={styles.column}>
          <button type="button" style={styles.back} onClick={() => viewStore.getState().setLessonRoute(null)}>
            ← {t("lesson.back")}
          </button>
          <div style={styles.card}>{t("paths.empty")}</div>
        </div>
      </div>
    );
  }

  const lesson = entry.lesson;
  const progress = loadProgress(accountKey);
  const done = selectLessonDone(progress, path.id, [lesson.id])[lesson.id];

  const navigate = (nextIndex: number) => {
    const next = entries[nextIndex];
    if (!next) return;
    viewStore.getState().setLessonRoute({
      pathId: path.id,
      courseId: next.courseId,
      lessonId: next.lesson.id,
    });
  };

  const markComplete = () => {
    recordCompletion(accountKey, "lesson", lesson.id, path.id);
    force((value) => value + 1);
  };

  const openLab = () => {
    if (lesson.type !== "lab") return;
    const doc = getLab(lesson.lab, lang);
    if (!doc) return;
    defaultStore.getState().loadLab(doc, [
      { lessonId: lesson.id, pathId: path.id, labId: lesson.lab },
    ]);
    viewStore.getState().setView("labs");
  };

  return (
    <div style={styles.root}>
      <div style={styles.column}>
        <button type="button" style={styles.back} onClick={() => viewStore.getState().setLessonRoute(null)}>
          ← {t("lesson.back")}
        </button>
        <p style={styles.breadcrumb}>{path.title} · {entry.courseTitle}</p>
        <article style={styles.card}>
          <p style={styles.type}>{lesson.type === "lab" ? t("paths.badgeLabs") : t("paths.badgeLessons")}</p>
          <h1 style={styles.title}>{lesson.title}</h1>
          <div style={styles.body}>{renderMarkdownLiteToReact(lesson.body ?? "")}</div>
          <div style={styles.actions}>
            {lesson.type === "text" ? (
              done ? (
                <span style={styles.complete} role="status">✓ {t("lesson.completed")}</span>
              ) : (
                <button type="button" style={styles.primary} onClick={markComplete}>{t("lesson.complete")}</button>
              )
            ) : (
              <>
                <button type="button" style={styles.primary} onClick={openLab}>{t("lesson.openLab")}</button>
                {done && <span style={styles.complete} role="status">✓ {t("lesson.completed")}</span>}
              </>
            )}
          </div>
        </article>
        <nav style={styles.nav} aria-label={t("nav.main")}>
          <button type="button" style={styles.secondary} disabled={index <= 0} onClick={() => navigate(index - 1)}>
            ← {t("lesson.prev")}
          </button>
          <button type="button" style={styles.secondary} disabled={index >= entries.length - 1} onClick={() => navigate(index + 1)}>
            {t("lesson.next")} →
          </button>
        </nav>
      </div>
    </div>
  );
}

/** Resolve a routed path for `PathsView` without duplicating loader logic. */
export function resolveLessonPath(route: LessonRoute, lang: string): PathDoc | null {
  return getPath(route.pathId, lang);
}
