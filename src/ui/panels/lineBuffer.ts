/**
 * Pure line-buffer helper for the CLI console's input accumulation.
 *
 * `splitLines` takes the raw input buffer and separates the COMPLETE lines
 * (each one ready to submit) from the partial remainder the user is still
 * typing. All three line terminators count — LF, CRLF, and a lone CR (what
 * xterm delivers on Enter) — and a CRLF pair is ONE terminator.
 */
export function splitLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split(/\r\n|\r|\n/);
  return { lines: parts.slice(0, -1), rest: parts[parts.length - 1] };
}
