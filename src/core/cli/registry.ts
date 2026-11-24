import type { PortId } from "../types";

/** CLI privilege/configuration modes. */
export type CliMode = "user" | "privileged" | "config" | "config-if";

/** The capabilities a command has while it runs. */
export interface CommandContext {
  /** The mode the command is running in (snapshot taken at `exec` time). */
  mode: CliMode;
  /**
   * Push `m` onto the engine's mode stack. `opts.interface` names the
   * interface a `config-if` entry is scoped to (see `currentInterface`).
   */
  setMode(m: CliMode, opts?: { interface?: PortId }): void;
  /** Pop the mode stack one level (no-op at the bottom entry). */
  exitMode(): void;
  /**
   * Advance the simulation clock by `ms`, running whatever events come due.
   *
   * NOTE: `advance` may ONLY be called from the `exec` path (host/CLI
   * invocation), never inside device event handlers — it runs nested
   * event processing on the host's clock.
   */
  advance(ms: number): void;
  /** The interface named by the current `config-if` mode, else null. */
  currentInterface(): PortId | null;
}

/** A device command: where it runs, how to match it, and what it does. */
export interface CommandDef {
  /** Space-separated tokens; `<name>` matches any single token into `args.name`. */
  pattern: string;
  modes: CliMode[];
  help: string;
  run(args: Record<string, string>, ctx: CommandContext): string | void;
}

interface ParsedPattern {
  tokens: string[];
  /** Tokens that must match literally (everything not shaped `<name>`). */
  literalCount: number;
}

/** Result of matching typed tokens against the registry. */
export type MatchResult =
  | { def: CommandDef; args: Record<string, string> }
  | "incomplete"
  | "nomatch"
  | { ambiguous: string };

function isParam(token: string): boolean {
  return /^<.+>$/.test(token);
}

function parsePattern(pattern: string): ParsedPattern {
  const tokens = pattern.trim().split(/\s+/).filter((t) => t.length > 0);
  return {
    tokens,
    literalCount: tokens.filter((t) => !isParam(t)).length,
  };
}

/**
 * Table of `CommandDef`s with token-pattern matching and IOS-style
 * keyword abbreviation.
 *
 * Matching rules:
 * - LITERAL tokens match a typed token when the typed token is a
 *   case-insensitive prefix of (or equal to) the pattern token.
 * - PARAM (`<name>`) tokens capture the typed token verbatim — parameter
 *   values never abbreviate.
 * - A candidate is a def in the mode whose every typed token matches;
 *   candidates shorter than the typed list are skipped.
 * - Precedence: an exact-full-literal match (every pattern token literal
 *   and equal to the typed token) wins outright. Otherwise: zero
 *   candidates -> `'nomatch'`; candidates but none with full arity ->
 *   `'incomplete'` (tokens too few for every candidate); exactly one
 *   candidate -> run it; two or more candidates with at least one
 *   full-arity -> `{ ambiguous }` with the typed input.
 */
export class CommandRegistry {
  private readonly entries: { def: CommandDef; parsed: ParsedPattern }[] = [];

  add(def: CommandDef): void {
    this.entries.push({ def, parsed: parsePattern(def.pattern) });
  }

  /**
   * Match `tokens` against this registry merged with `others`. The merged
   * candidate pool is what ambiguity resolution runs over, so a typed
   * abbreviation that prefix-matches both a built-in and a device command
   * is reported ambiguous rather than silently resolving to whichever
   * registry was consulted first.
   */
  match(mode: CliMode, tokens: string[], ...others: CommandRegistry[]): MatchResult {
    if (tokens.length === 0) return "nomatch";
    const entries = [
      ...this.entries,
      ...others.flatMap((o) => o.entries),
    ];
    let exact: { def: CommandDef; args: Record<string, string> } | null = null;
    let exactCount = 0;
    const candidates: { def: CommandDef; args: Record<string, string> }[] = [];
    let anyFull = false;
    for (const { def, parsed: p } of entries) {
      if (!def.modes.includes(mode)) continue;
      if (tokens.length > p.tokens.length) continue;
      const args: Record<string, string> = {};
      let ok = true;
      let literalsExact = true;
      for (let i = 0; i < tokens.length; i++) {
        const pat = p.tokens[i];
        if (isParam(pat)) {
          args[pat.slice(1, -1)] = tokens[i];
          continue;
        }
        const typed = tokens[i].toLowerCase();
        const literal = pat.toLowerCase();
        if (typed === literal) continue;
        if (literal.startsWith(typed)) {
          literalsExact = false;
          continue;
        }
        ok = false;
        break;
      }
      if (!ok) continue;
      const full = tokens.length === p.tokens.length;
      const allLiterals = p.literalCount === p.tokens.length;
      if (full && literalsExact && allLiterals) {
        exactCount++;
        if (!exact) exact = { def, args };
      } else {
        if (full) anyFull = true;
        candidates.push({ def, args });
      }
    }
    if (exactCount === 1) return exact!;
    if (exactCount > 1) return { ambiguous: tokens.join(" ") };
    if (candidates.length === 0) return "nomatch";
    if (!anyFull) return "incomplete";
    if (candidates.length > 1) return { ambiguous: tokens.join(" ") };
    return candidates[0];
  }
}
