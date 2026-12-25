/**
 * Where the gateway's own time goes before a request reaches its node: one span per step, kept with the request
 * (requests.gw_spans, migration 0026) and sent to the buyer as a `Server-Timing` header.
 *
 * Steps overlap when they run at the same time, so spans do not add up to the whole: `queueMs` is the whole. A Worker's
 * clock stands still while it computes, so a span is the time a step waited on something (a database read, another
 * object), not CPU time.
 */

/** Name, start and duration; the times in ms from accepting the request. */
export type Span = [name: string, startMs: number, ms: number];

export class Spans {
  readonly list: Span[] = [];
  constructor(
    private readonly acceptedAt: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Note a step that began at `startedAt` (unix ms) and ends now: a node that was tried and did not answer. */
  add(name: string, startedAt: number): void {
    this.list.push([name, startedAt - this.acceptedAt, this.now() - startedAt]);
  }

  /** Run a step and note how long it took, also when it fails. */
  async time<T>(name: string, step: () => Promise<T>): Promise<T> {
    const start = this.now();
    try {
      return await step();
    } finally {
      this.add(name, start);
    }
  }
}

/** The spans as a `Server-Timing` header: `gateway` is the whole time before the node had the request. */
export function serverTiming(spans: Span[], queueMs: number): string {
  return [`gateway;dur=${queueMs}`, ...spans.map(([name, , ms]) => `${name};dur=${ms}`)].join(", ");
}
