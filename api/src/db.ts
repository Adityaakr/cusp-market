/**
 * Which copy of the database a read uses. Writes, and every read not named here, go to the primary, in one region.
 * With read replication on, `nearest` reads the copy closest to the request, which may be a moment behind the primary;
 * with it off, it reads the primary too.
 */
export type Reads = Pick<D1Database, "prepare" | "batch">;

/** For reads that are cached for seconds anyway: a copy that is a moment behind is as good. */
export const nearest = (db: D1Database): Reads => (typeof db.withSession === "function" ? db.withSession("first-unconstrained") : db);

/**
 * Read one thing from the nearest copy, and from the primary when it is not there: it may have been written a moment
 * ago. So nobody is told a key does not exist by a copy that has not heard of it yet.
 */
export async function nearestThenPrimary<T>(db: D1Database, read: (from: Reads) => Promise<T | null>): Promise<T | null> {
  if (typeof db.withSession !== "function") return read(db);
  return (await read(nearest(db))) ?? read(db.withSession("first-primary"));
}
