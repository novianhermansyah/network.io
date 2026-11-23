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
 * Table of `CommandDef`s with token-pattern matching.
 *
 * A full match beats a prefix match; among full matches, the def with
 * more literal tokens wins (first registered wins a tie); a token-prefix
 * of some def in the mode reports `'incomplete'`; anything else reports
 * `'nomatch'`.
 */
export class CommandRegistry {
  private readonly defs: CommandDef[] = [];
  private readonly patterns = new Map<CommandDef, ParsedPattern>();

  add(def: CommandDef): void {
    this.defs.push(def);
    this.patterns.set(def, parsePattern(def.pattern));
  }

  match(
    mode: CliMode,
    tokens: string[],
  ): { def: CommandDef; args: Record<string, string> } | "incomplete" | "nomatch" {
    if (tokens.length === 0) return "nomatch";
    let best: { def: CommandDef; args: Record<string, string> } | null = null;
    let bestLiterals = -1;
    let incomplete = false;
    for (const def of this.defs) {
      if (!def.modes.includes(mode)) continue;
      const p = this.patterns.get(def);
      if (!p || tokens.length > p.tokens.length) continue;
      const args: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < tokens.length; i++) {
        const pat = p.tokens[i];
        if (isParam(pat)) {
          args[pat.slice(1, -1)] = tokens[i];
        } else if (pat !== tokens[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (tokens.length === p.tokens.length) {
        if (p.literalCount > bestLiterals) {
          best = { def, args };
          bestLiterals = p.literalCount;
        }
      } else {
        incomplete = true;
      }
    }
    if (best) return best;
    return incomplete ? "incomplete" : "nomatch";
  }
}
