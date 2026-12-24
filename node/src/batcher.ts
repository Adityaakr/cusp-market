/** Batches raw chunks into `chunks` frames: flush at 16 chunks or 50 ms after the first unsent chunk (spec section 5). */
export const BATCH_MAX_CHUNKS = 16;
export const BATCH_MAX_MS = 50;

export class ChunkBatcher {
  private buf: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly flushTo: (data: string[]) => void,
    private readonly maxChunks = BATCH_MAX_CHUNKS,
    private readonly maxMs = BATCH_MAX_MS,
  ) {}

  push(raw: string): void {
    this.buf.push(raw);
    if (this.buf.length >= this.maxChunks) return this.flush();
    if (!this.timer) this.timer = setTimeout(() => this.flush(), this.maxMs);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.buf.length) return;
    const data = this.buf;
    this.buf = [];
    this.flushTo(data);
  }

  /** Drop anything unsent (after a cancel). */
  discard(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.buf = [];
  }
}
