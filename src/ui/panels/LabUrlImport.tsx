import { useState } from "react";
import type { CSSProperties } from "react";
import { t } from "../../i18n";
import {
  ExternalLabError,
  fetchLabFromUrl,
  normalizeUrl,
} from "../../lab/external";
import { LabValidationError } from "../../lab/schema";
import type { LabDoc } from "../../lab/schema";

const styles: Record<string, CSSProperties> = {
  bar: {
    display: "flex",
    gap: "8px",
    marginTop: "8px",
    flexWrap: "wrap",
  },
  input: {
    flex: 1,
    minWidth: "180px",
    boxSizing: "border-box",
    padding: "4px 8px",
    fontSize: "12px",
    fontFamily: "inherit",
    color: "var(--text)",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
  },
  button: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 10px",
    fontSize: "12px",
    cursor: "pointer",
    flexShrink: 0,
  },
  buttonBusy: {
    background: "var(--panel)",
    color: "var(--text-mute)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 10px",
    fontSize: "12px",
    cursor: "wait",
    flexShrink: 0,
  },
  loaded: {
    margin: "6px 0 0",
    fontSize: "11px",
    color: "var(--ok)",
  },
  unverified: {
    margin: "4px 0 0",
    fontSize: "11px",
    color: "var(--warn)",
  },
  errorBox: {
    margin: "6px 0 0",
    padding: "6px 8px",
    background: "var(--danger-bg)",
    border: "1px solid var(--danger)",
    borderRadius: "var(--radius-sm)",
    color: "var(--danger)",
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "11px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
};

interface LabUrlImportProps {
  /** Called with the validated document after a successful fetch. */
  onImported: (doc: LabDoc) => void;
}

/**
 * "Load lab from URL": paste any http(s) URL serving a `netlab/1`
 * document (a gist raw link, a static host, …) and load it through the
 * same `parseLab` gate as a file import.
 *
 * A direct URL import has no registry pin, so it reports the body's
 * SHA-256 and labels the lab *unverified* — provenance the learner can
 * compare against a registry entry later. Size is guarded before the
 * body is read (see `fetchLabFromUrl`).
 */
export function LabUrlImport({ onImported }: LabUrlImportProps) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<{ title: string; sha256: string } | null>(null);

  const loadFromUrl = async () => {
    setErrors([]);
    setLoaded(null);
    const target = normalizeUrl(url);
    if (target === null) {
      setErrors([t("lab.url.notUrl")]);
      return;
    }
    setBusy(true);
    try {
      const { doc, sha256 } = await fetchLabFromUrl(target);
      setLoaded({ title: doc.meta.title, sha256 });
      onImported(doc);
    } catch (err) {
      if (err instanceof LabValidationError) setErrors(err.errors);
      else if (err instanceof ExternalLabError) setErrors([err.message]);
      else setErrors([String(err)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div style={styles.bar}>
        <input
          type="url"
          style={styles.input}
          placeholder={t("lab.url.placeholder")}
          aria-label={t("lab.url.heading")}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !busy) void loadFromUrl();
          }}
        />
        <button
          type="button"
          style={busy ? styles.buttonBusy : styles.button}
          disabled={busy}
          onClick={() => void loadFromUrl()}
        >
          {busy ? t("lab.url.loading") : t("lab.url.load")}
        </button>
      </div>
      {loaded !== null && (
        <>
          <p style={styles.loaded}>{`${t("lab.url.loaded")}: ${loaded.title}`}</p>
          <p style={styles.unverified}>
            {`${t("lab.url.unverified")} · sha256 ${loaded.sha256.slice(0, 12)}…`}
          </p>
        </>
      )}
      {errors.length > 0 && (
        <pre style={styles.errorBox} role="alert">
          {errors.join("\n")}
        </pre>
      )}
    </div>
  );
}