import { useState } from "react";
import type { CSSProperties } from "react";
import { t } from "../../i18n";
import {
  ExternalLabError,
  fetchLabFromUrl,
  fetchRegistry,
  normalizeUrl,
  resolveLabUrl,
} from "../../lab/external";
import type { RegistryEntry } from "../../lab/external";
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
  list: {
    listStyle: "none",
    margin: "8px 0 0",
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    width: "100%",
    boxSizing: "border-box",
    textAlign: "left",
    background: "var(--bg)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "8px",
    fontSize: "12px",
    cursor: "pointer",
    fontFamily: "inherit",
  },
  title: { fontWeight: 600 },
  meta: { fontSize: "11px", color: "var(--text-mute)" },
  badge: {
    alignSelf: "flex-start",
    background: "var(--ok-bg)",
    color: "var(--ok)",
    border: "1px solid var(--ok)",
    borderRadius: "var(--radius-sm)",
    padding: "0 6px",
    fontSize: "10px",
  },
  badgeWarn: {
    alignSelf: "flex-start",
    background: "var(--warn-bg)",
    color: "var(--warn)",
    border: "1px solid var(--warn)",
    borderRadius: "var(--radius-sm)",
    padding: "0 6px",
    fontSize: "10px",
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

interface LabRegistryProps {
  onImported: (doc: LabDoc) => void;
}

/**
 * Browse a community lab registry: paste a `netlabs-registry/1` URL, list
 * its labs, and load one. When an entry pins `sha256` the lab's bytes are
 * verified before it loads (a green "verified" badge); unpinned entries
 * load with a warn-coloured "unpinned" badge — provenance, shown, never
 * hidden. The registry's URL is kept as the base for relative entries.
 */
export function LabRegistry({ onImported }: LabRegistryProps) {
  const [registryUrl, setRegistryUrl] = useState("");
  const [labs, setLabs] = useState<{ registryUrl: string; entry: RegistryEntry }[] | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const openRegistry = async () => {
    setErrors([]);
    const url = normalizeUrl(registryUrl);
    if (url === null) {
      setErrors([t("lab.registry.notUrl")]);
      return;
    }
    setBusy(true);
    try {
      const registry = await fetchRegistry(url);
      setLabs(registry.labs.map((entry) => ({ registryUrl: url, entry })));
    } catch (err) {
      setLabs(null);
      setErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setBusy(false);
    }
  };

  const loadEntry = async (registryUrlOf: string, entry: RegistryEntry) => {
    setErrors([]);
    setBusy(true);
    try {
      const url = resolveLabUrl(registryUrlOf, entry.url);
      const { doc } = await fetchLabFromUrl(url, { expectedSha256: entry.sha256 });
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
          placeholder={t("lab.registry.placeholder")}
          aria-label={t("lab.registry.heading")}
          value={registryUrl}
          onChange={(e) => setRegistryUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !busy) void openRegistry();
          }}
        />
        <button
          type="button"
          style={styles.button}
          disabled={busy}
          onClick={() => void openRegistry()}
        >
          {busy ? t("lab.url.loading") : t("lab.registry.open")}
        </button>
      </div>
      {labs !== null && labs.length === 0 && (
        <p style={styles.meta}>{t("lab.registry.empty")}</p>
      )}
      {labs !== null && labs.length > 0 && (
        <ul style={styles.list}>
          {labs.map(({ registryUrl: base, entry }) => (
            <li key={`${base}|${entry.id}`}>
              <button
                type="button"
                style={styles.row}
                disabled={busy}
                onClick={() => void loadEntry(base, entry)}
              >
                <span style={styles.title}>{entry.title}</span>
                <span style={styles.meta}>
                  {[entry.author, entry.id].filter(Boolean).join(" · ")}
                </span>
                <span style={entry.sha256 ? styles.badge : styles.badgeWarn}>
                  {entry.sha256 ? t("lab.registry.verified") : t("lab.registry.unpinned")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {errors.length > 0 && (
        <pre style={styles.errorBox} role="alert">
          {errors.join("\n")}
        </pre>
      )}
    </div>
  );
}