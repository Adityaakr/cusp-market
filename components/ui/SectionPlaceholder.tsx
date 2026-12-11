/**
 * Temporary stand-in rendered by unbuilt home-page sections. A section worker
 * replaces the whole section component and drops this import.
 */
import styles from "./SectionPlaceholder.module.css";

export function SectionPlaceholder({ name }: { name: string }) {
  return (
    <div className={styles.placeholder}>
      <span className="t-subtitle">Section placeholder: {name}</span>
    </div>
  );
}
