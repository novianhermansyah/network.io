import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useStore } from "zustand";
import { t } from "../../i18n";
import { defaultStore } from "../state/topologyStore";
import { splitLines } from "./lineBuffer";
import "@xterm/xterm/css/xterm.css";

/**
 * The xterm terminal bound to the SELECTED device: each completed input
 * line goes through the store's `sendCli`, the command's output is
 * appended, and the device's prompt (from the CLI response) is echoed
 * before the next input line, IOS-style.
 *
 * Input accumulation: raw keystrokes land in a buffer (`splitLines`
 * separates complete lines from the partial remainder), so a pasted
 * multi-line block submits each line in order. Local line editing
 * (character echo, backspace) happens as the user types; submissions are
 * serialized through a promise queue so responses append in order.
 */
export function CliConsole() {
  const selectedId = useStore(defaultStore, (s) => s.selectedId);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  /** Device the terminal is currently bound to (cleared on rebind). */
  const deviceRef = useRef<string | null>(null);
  /** Partial input line the user is still typing. */
  const inputRef = useRef("");
  /** Serializes command submissions so responses append in order. */
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  /**
   * Last prompt per device, learned from each command's OWN result (never
   * re-read from the shared store slices — that mis-attributes output when
   * two commands settle together).
   */
  const promptsRef = useRef<Record<string, string>>({});

  // Create the terminal once; it is rebound (not recreated) per device.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      theme: {
        // xterm renders to a canvas, so this theme needs literal hex
        // values rather than the theme.css custom properties. These
        // mirror the B1 tokens (--bg, --text, --border).
        background: "#0f1725",
        foreground: "#f1f5f9",
        cursor: "#f1f5f9",
        selectionBackground: "#2b3a52",
      },
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize: 12,
      cursorBlink: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    fit.fit();
    termRef.current = term;

    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(container);

    /**
     * Run one completed input line: `sendCli` (the single CLI entry
     * point), then append the response's OWN output and echo the fresh
     * prompt from that same result. A failed request resolves `null` (the
     * error is in the log panel); the console just re-echoes the prompt.
     * A device switch while the command was in flight discards the result.
     */
    const runLine = async (deviceId: string, line: string): Promise<void> => {
      const result = await defaultStore.getState().sendCli(deviceId, line);
      if (deviceRef.current !== deviceId) return;

      if (result) {
        promptsRef.current[deviceId] = result.prompt;
        if (result.cliOutput) {
          let text = result.cliOutput.replace(/\r\n|\r|\n/g, "\r\n");
          if (!text.endsWith("\r\n")) text += "\r\n";
          term.write(text);
        }
        term.write(result.prompt);
      } else {
        term.write(promptFor(promptsRef.current, deviceId));
      }
    };

    term.onData((data) => {
      const dev = deviceRef.current;
      if (!dev) return;

      // Backspace: edit the partial line and un-echo the character.
      if (data === "\x7f" || data === "\x08") {
        if (inputRef.current.length > 0) {
          inputRef.current = inputRef.current.slice(0, -1);
          term.write("\b \b");
        }
        return;
      }
      // Ctrl+C: abandon the line being typed.
      if (data === "\x03") {
        inputRef.current = "";
        term.write("^C\r\n");
        term.write(promptFor(promptsRef.current, dev));
        return;
      }
      // Escape sequences (arrows etc.): no history navigation.
      if (data.startsWith("\x1b")) return;

      // Echo what was typed (terminators become CRLF) and accumulate.
      term.write(data.replace(/\r\n|\r|\n/g, "\r\n"));
      inputRef.current += data;
      const { lines, rest } = splitLines(inputRef.current);
      inputRef.current = rest;
      for (const line of lines) {
        queueRef.current = queueRef.current.then(() => runLine(dev, line));
      }
    });

    return () => {
      observer.disconnect();
      term.dispose();
      termRef.current = null;
    };
  }, []);

  // Rebind the terminal when the selection changes: clear the screen,
  // drop any partial input, and show the device's prompt.
  useEffect(() => {
    deviceRef.current = selectedId;
    inputRef.current = "";
    queueRef.current = Promise.resolve();
    const term = termRef.current;
    if (!term) return;
    term.reset();
    if (selectedId) {
      term.write(promptFor(promptsRef.current, selectedId));
      term.focus();
    } else {
      term.write(`${t("console.selectDevice")}\r\n`);
    }
  }, [selectedId]);

  return (
    <div
      ref={containerRef}
      style={{ width: "100%", height: "100%", minHeight: 0 }}
    />
  );
}

/**
 * The device's prompt: the one learned from its last command result, or
 * the plain user-mode default (`<id>>`) before any command has run. Every
 * device starts in user mode, so the default matches the engine's prompt.
 */
function promptFor(
  prompts: Record<string, string>,
  deviceId: string,
): string {
  return prompts[deviceId] ?? `${deviceId}>`;
}
