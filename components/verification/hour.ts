/** A unix hour as people read it, in UTC so every visitor sees the hour the root is filed under. */
export function hourOf(epoch: number): string {
  const d = new Date(epoch * 3_600_000);
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const h = (n: number) => String(n % 24).padStart(2, "0");
  return `${day}, ${h(d.getUTCHours())}:00 to ${h(d.getUTCHours() + 1)}:00 UTC`;
}
