/**
 * The template's Examples card (1120 x 335): a white text surface (pixel icon,
 * title, body, tags) beside a framed image panel, sides alternating per card.
 * Reused by the Open Marketplace section so it reads as a native template section.
 */
import type { ReactNode } from "react";
import { Appear } from "@/components/ui/Appear";
import { CornerBrackets } from "@/components/ui/Card";
import { FrameGrid } from "./FrameGrid";
import { PixelIcon, type PixelIconName } from "./PixelIcon";
import styles from "./ShowcaseCard.module.css";

type ShowcaseCardProps = {
  icon: PixelIconName;
  iconColor: string;
  title: string;
  body: ReactNode;
  tags: string[];
  caption: string;
  /** Status pill shown above the title (e.g. "Planned"). */
  status?: ReactNode;
  reverse?: boolean;
  image: ReactNode;
  imageLabel: string;
  headingLevel?: "h3" | "h4";
};

export function ShowcaseCard({
  icon,
  iconColor,
  title,
  body,
  tags,
  caption,
  status,
  reverse = false,
  image,
  imageLabel,
  headingLevel = "h3",
}: ShowcaseCardProps) {
  const Heading = headingLevel;
  return (
    <Appear y={40} className={`${styles.card} ${reverse ? styles.reverse : ""}`} as="li">
      <div className={styles.textCell}>
        <CornerBrackets />
        <article className={styles.text}>
          <div className={styles.iconRow}>
            <PixelIcon name={icon} size={32} color={iconColor} />
            {status}
          </div>
          <div className={styles.copy}>
            <Heading className="t-title-24">{title}</Heading>
            <div className={`t-body-15 ${styles.body}`}>{body}</div>
          </div>
          <p className="t-body-12">
            {tags.map((tag, i) => (
              <span key={tag}>
                {i > 0 ? <span aria-hidden="true"> | </span> : null}
                {tag}
              </span>
            ))}
          </p>
        </article>
      </div>
      <div className={styles.imageCell}>
        <FrameGrid layout="examples" caption={caption}>
          <div className={styles.image} role="img" aria-label={imageLabel}>
            {image}
          </div>
        </FrameGrid>
      </div>
    </Appear>
  );
}
