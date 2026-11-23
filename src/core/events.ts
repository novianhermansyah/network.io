/**
 * Deterministic time-ordered event queue.
 *
 * Events are ordered by `time` ascending; ties are broken by insertion
 * order (first scheduled runs first). This determinism is what the
 * simulation engine relies on for reproducible runs.
 */

interface QueueEntry {
  time: number;
  seq: number;
  run: () => void;
}

export class EventQueue {
  private entries: QueueEntry[] = [];
  private seq = 0;

  /** Schedule `run` to fire at `time`. Ordering: time ascending, then insertion order. */
  schedule(time: number, run: () => void): void {
    const entry: QueueEntry = { time, seq: this.seq++, run };
    // Sort-on-insert by (time, seq): every entry already in the queue has a
    // smaller seq, so inserting before the first strictly-later `time` keeps
    // ties in insertion order.
    const at = this.entries.findIndex((e) => e.time > entry.time);
    if (at === -1) {
      this.entries.push(entry);
    } else {
      this.entries.splice(at, 0, entry);
    }
  }

  /** Pop the earliest event, or `undefined` when the queue is empty. */
  next(): { time: number; run: () => void } | undefined {
    const entry = this.entries.shift();
    if (!entry) return undefined;
    return { time: entry.time, run: entry.run };
  }

  /** Time of the earliest event without popping it. */
  get nextTime(): number | undefined {
    return this.entries[0]?.time;
  }

  /** Number of scheduled events. */
  get size(): number {
    return this.entries.length;
  }
}
