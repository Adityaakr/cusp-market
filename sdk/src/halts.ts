/**
 * Protocol halts (P-5), mirroring `Config::halted_secs` and `Block::clock` in `protocol/programs/cusp/src/state.rs`.
 * A pause or an emergency freeze stops every block's clock, up to the block's `maxClockStopSecs`, so no deadline
 * runs out while the protocol is halted and none reopens afterwards.
 */

export interface HaltState {
  paused: boolean;
  pauseExpiresAt: number;
  frozenUntil: number;
  haltAccumSecs: number;
  haltStartedAt: number;
}

export function isPaused(c: HaltState, now: number): boolean {
  return c.paused && now < c.pauseExpiresAt;
}

export function isFrozen(c: HaltState, now: number): boolean {
  return now < c.frozenUntil;
}

/** Total seconds the protocol has been halted up to `now`. Never decreases. */
export function haltedSecs(c: HaltState, now: number): number {
  const end = Math.max(c.paused ? c.pauseExpiresAt : 0, c.frozenUntil);
  const open = c.haltStartedAt > 0 ? Math.max(Math.min(now, end) - c.haltStartedAt, 0) : 0;
  return c.haltAccumSecs + open;
}

/** A block's clock: wall time minus the halts since it was listed, capped. Its deadlines are on this clock. */
export function blockClock(b: { haltBase: number; maxClockStopSecs: number }, c: HaltState, now: number): number {
  const stopped = Math.min(Math.max(haltedSecs(c, now) - b.haltBase, 0), b.maxClockStopSecs);
  return now - stopped;
}
