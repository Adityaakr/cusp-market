/** Full wording everywhere except tablet, where the shorter wording fits the narrow cards. */
import type { Text } from "./data";
import styles from "./Pricing.module.css";

export function Fit({ text }: { text: Text }) {
  if (!text.short) return <>{text.full}</>;
  return (
    <>
      <span className={styles.full}>{text.full}</span>
      <span className={styles.short}>{text.short}</span>
    </>
  );
}
