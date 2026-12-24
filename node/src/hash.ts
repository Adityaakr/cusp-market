import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

/** SHA-256 of a local file, streamed. `onBytes` hears how much was read, chunk by chunk. */
export async function sha256File(path: string, onBytes?: (n: number) => void): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 8 * 1024 * 1024 })) {
    h.update(chunk as Buffer);
    onBytes?.((chunk as Buffer).length);
  }
  return h.digest("hex");
}
