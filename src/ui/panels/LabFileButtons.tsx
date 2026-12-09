import { useRef, useState } from "react";
import type { CSSProperties } from "react";
import { t } from "../../i18n";
import { MAX_LAB_CHARS, LabValidationError, parseLab } from "../../lab/schema";
import type { LabDoc } from "../../lab/schema";

const styles: Record<string, CSSProperties> = {
  bar: {
    display: "flex",
    gap: "8px",
    marginTop: "10px",
    flexWrap: "wrap",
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
  errorBox: {
    margin: "8px 0 0",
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

interface LabFileButtonsProps {
  /** Build the lab document the "Export lab JSON" button downloads. */
  getDoc: () => LabDoc | null;
  /** Called with the validated document after a successful import. */
  onImported: (doc: LabDoc) => void;
}

/** File-name-safe slug of a lab title (fallback "lab"). */
function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "lab";
}

/**
 * "Export lab JSON" / "Import lab JSON" with a red validation box: every
 * `parseLab` error is shown VERBATIM (the joined `errors` array), and
 * exports are run through `parseLab` first so a downloaded file always
 * re-imports cleanly.
 */
export function LabFileButtons({ getDoc, onImported }: LabFileButtonsProps) {
  const [errors, setErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const exportLab = () => {
    setErrors([]);
    let doc: LabDoc;
    try {
      const built = getDoc();
      if (!built) {
        setErrors([t("lab.file.nothingToExport")]);
        return;
      }
      doc = parseLab(built);
    } catch (err) {
      setErrors(
        err instanceof LabValidationError ? err.errors : [String(err)],
      );
      return;
    }
    const blob = new Blob([JSON.stringify(doc, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug(doc.meta.title)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importFile = async (file: File) => {
    setErrors([]);
    // Size guard BEFORE reading: a community lab must never be able to
    // balloon memory (a 200 MiB "lab.json" is not a lab).
    if (file.size > MAX_LAB_CHARS) {
      setErrors([
        `${t("lab.file.tooLarge")} (${file.size} > ${MAX_LAB_CHARS} characters)`,
      ]);
      return;
    }
    try {
      const text = await file.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (err) {
        setErrors([
          `${t("lab.file.notJson")} ${err instanceof Error ? err.message : String(err)}`,
        ]);
        return;
      }
      onImported(parseLab(json));
    } catch (err) {
      setErrors(
        err instanceof LabValidationError ? err.errors : [String(err)],
      );
    }
  };

  return (
    <div>
      <div style={styles.bar}>
        <button type="button" style={styles.button} onClick={exportLab}>
          {t("lab.file.export")}
        </button>
        <button
          type="button"
          style={styles.button}
          onClick={() => inputRef.current?.click()}
        >
          {t("lab.file.import")}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Cleared so re-picking the same file fires `change` again.
            e.target.value = "";
            if (file) void importFile(file);
          }}
        />
      </div>
      {errors.length > 0 && (
        <pre style={styles.errorBox} role="alert">
          {errors.join("\n")}
        </pre>
      )}
    </div>
  );
}
