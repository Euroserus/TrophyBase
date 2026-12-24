/**
 * Hybrid logical clock. Strings sort in causal order: an edit always sorts after the version it
 * was based on, even when the phone that made it has the wrong time.
 */
const MS = 13;
const COUNTER = 4;
export const HLC_PATTERN = /^\d{13}-[0-9a-f]{4}-[a-z0-9]{6,24}$/;

export function randomId(length = 12): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const out: string[] = [];
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // 252 is the largest multiple of 36 in a byte; skipping the rest keeps ids unbiased.
      if (b < 252 && out.length < length) out.push(alphabet[b % 36]!);
    }
  }
  return out.join("");
}

export class Clock {
  private ms = 0;
  private counter = 0;
  readonly node: string;
  private readonly now: () => number;

  constructor(node: string = randomId(10), now: () => number = Date.now) {
    this.node = node;
    this.now = now;
  }

  next(): string {
    const wall = this.now();
    if (wall > this.ms) {
      this.ms = wall;
      this.counter = 0;
    } else if (++this.counter > 0xffff) {
      this.ms++;
      this.counter = 0;
    }
    return `${String(this.ms).padStart(MS, "0")}-${this.counter.toString(16).padStart(COUNTER, "0")}-${this.node}`;
  }

  /** Move past a timestamp seen elsewhere so that later edits here sort after it. */
  observe(hlc: string): void {
    const ms = Number(hlc.slice(0, MS));
    const counter = parseInt(hlc.slice(MS + 1, MS + 1 + COUNTER), 16);
    if (!Number.isFinite(ms) || !Number.isFinite(counter)) return;
    if (ms > this.ms || (ms === this.ms && counter > this.counter)) {
      this.ms = ms;
      this.counter = counter;
    }
  }
}
