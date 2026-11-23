import type { PortId } from "../types";
import type { CliMode, CommandContext, CommandDef } from "./registry";
import { CommandRegistry } from "./registry";

/** Pinned CLI error: no command matched the input line. */
const ERR_NOMATCH = "% Invalid input detected at '^' marker.";
/** Pinned CLI error: the input is a token-prefix of a command but too short. */
const ERR_INCOMPLETE = "% Incomplete command.";

interface ModeEntry {
  mode: CliMode;
  /** Interface scoped to this mode entry (`config-if` only), else null. */
  iface: PortId | null;
}

/**
 * IOS-like CLI: a mode stack with prompts, engine built-ins
 * (`enable`, `exit`, `end`, `configure terminal`, `hostname <name>`),
 * `help`/`?` listings, and registry-driven command dispatch.
 */
export class CliEngine {
  private name: string;
  private readonly registry = new CommandRegistry();
  private readonly commands: CommandDef[];
  private readonly enableCommand: boolean;
  private stack: ModeEntry[];
  private advanceFn: ((ms: number) => void) | null = null;
  private onHostnameChange: ((name: string) => void) | null = null;

  constructor(cfg: {
    name: string;
    commands: CommandDef[];
    initialMode?: CliMode;
    enableCommand?: boolean;
    onHostnameChange?: (name: string) => void;
  }) {
    this.name = cfg.name;
    this.commands = cfg.commands;
    this.enableCommand = cfg.enableCommand ?? false;
    this.onHostnameChange = cfg.onHostnameChange ?? null;
    this.stack = [{ mode: cfg.initialMode ?? "user", iface: null }];
    for (const def of cfg.commands) this.registry.add(def);
  }

  /**
   * Wire the host's simulation clock into `CommandContext.advance` so
   * commands that step virtual time (`ping`) can run due events. The
   * host passes its `SimulationEngine.advance`; unwired `ctx.advance`
   * calls throw.
   */
  attachAdvance(fn: (ms: number) => void): void {
    this.advanceFn = fn;
  }

  /** Run one CLI line and return its output ('' for silent commands). */
  exec(line: string): string {
    const trimmed = line.trim();
    if (trimmed === "") return "";
    if (trimmed === "help" || trimmed.endsWith("?")) return this.helpListing();
    const tokens = trimmed.split(/\s+/);
    const builtin = this.runBuiltIn(tokens);
    if (builtin !== undefined) return builtin;
    const m = this.registry.match(this.mode, tokens);
    if (m === "incomplete") return ERR_INCOMPLETE;
    if (m === "nomatch") return ERR_NOMATCH;
    const out = m.def.run(m.args, this.makeContext());
    return typeof out === "string" ? out : "";
  }

  /** The prompt string for the current mode. */
  get prompt(): string {
    switch (this.mode) {
      case "user":
        return `${this.name}>`;
      case "privileged":
        return `${this.name}#`;
      case "config":
        return `${this.name}(config)#`;
      case "config-if":
        return `${this.name}(config-if)#`;
    }
  }

  /** The mode at the top of the stack. */
  get mode(): CliMode {
    return this.stack[this.stack.length - 1].mode;
  }

  /** Engine built-ins, handled before registry matching. */
  private runBuiltIn(tokens: string[]): string | undefined {
    if (tokens.length === 1 && tokens[0] === "enable") {
      if (!this.enableCommand) return ERR_NOMATCH;
      if (this.mode === "user") this.pushMode("privileged", null);
      else if (this.mode !== "privileged") return ERR_NOMATCH;
      return "";
    }
    if (tokens.length === 1 && tokens[0] === "exit") {
      this.popMode();
      return "";
    }
    if (tokens.length === 1 && tokens[0] === "end") {
      if (!this.enableCommand || this.mode === "user") return ERR_NOMATCH;
      // Unwind every config level back to privileged EXEC, keeping the
      // user -> privileged ladder below it intact.
      const idx = this.stack.findIndex((e) => e.mode === "privileged");
      if (idx >= 0) this.stack.length = idx + 1;
      else this.stack = [{ mode: "privileged", iface: null }];
      return "";
    }
    if (tokens.length === 2 && tokens[0] === "configure" && tokens[1] === "terminal") {
      if (!this.enableCommand || this.mode !== "privileged") return ERR_NOMATCH;
      this.pushMode("config", null);
      return "";
    }
    if (tokens.length === 2 && tokens[0] === "hostname") {
      this.name = tokens[1];
      this.onHostnameChange?.(this.name);
      return "";
    }
    return undefined;
  }

  /** Help strings of the current mode's registered commands. */
  private helpListing(): string {
    return this.commands
      .filter((d) => d.modes.includes(this.mode))
      .map((d) => d.help)
      .join("\n");
  }

  private makeContext(): CommandContext {
    return {
      mode: this.mode,
      setMode: (m, opts) => this.pushMode(m, opts?.interface ?? null),
      exitMode: () => this.popMode(),
      advance: (ms) => {
        if (!this.advanceFn) {
          throw new Error(
            "CommandContext.advance: no simulation engine attached (wire it via CliEngine.attachAdvance)",
          );
        }
        this.advanceFn(ms);
      },
      currentInterface: () => this.stack[this.stack.length - 1].iface,
    };
  }

  private pushMode(mode: CliMode, iface: PortId | null): void {
    this.stack.push({ mode, iface });
  }

  private popMode(): void {
    // No-op at the bottom of the stack (user mode).
    if (this.stack.length > 1) this.stack.pop();
  }
}
