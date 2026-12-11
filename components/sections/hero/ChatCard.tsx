/**
 * Hero input card (template "Chat input"), relabelled for CUSP: the tabs are the
 * claim lifecycle verbs from the product doc. Purely illustrative, not interactive.
 */
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { DotGridIcon, SparkleIcon, WaveformIcon } from "@/components/ui/Icons";
import styles from "./Hero.module.css";

const tabs: { label: string; tone: BadgeTone }[] = [
  { label: "Buy", tone: "blue" },
  { label: "Redeem", tone: "green" },
  { label: "Resell", tone: "yellow" },
  { label: "Settle", tone: "violet" },
];

export function ChatCard() {
  return (
    <div className={styles.chat} aria-hidden="true">
      <div className={styles.chatTop}>
        <SparkleIcon className={styles.chatSparkle} />
        <span className={`t-body-14 ${styles.chatPlaceholder}`}>Pick a model, size and month</span>
      </div>
      <div className={styles.chatBottom}>
        <div className={styles.tabs}>
          {tabs.map((tab, i) => (
            <Badge
              key={tab.label}
              variant="tab"
              tone={tab.tone}
              active={i === 0}
              icon={<DotGridIcon />}
              className={i === 0 ? undefined : styles.tabInactive}
            >
              <span className={i === 0 ? undefined : styles.tabLabel}>{tab.label}</span>
            </Badge>
          ))}
        </div>
        <span className={styles.voice}>
          <WaveformIcon />
        </span>
      </div>
    </div>
  );
}
