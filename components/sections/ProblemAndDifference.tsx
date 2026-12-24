/**
 * Problem And Difference section (template section Ek6zK8wJs), rebuilt for CUSP.
 * Header and cards: closed gateways and unchecked open networks, against CUSP (copy in story/content.ts). Each card
 * opens with a small illustration of its point (ProblemArt) above the title and its list.
 */
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { problem } from "./story/content";
import { ProblemArt } from "./story/ProblemArt";
import { CheckGlyph, GridFrame, MinusGlyph, StarBullet, XGlyph } from "./story/parts";
import shell from "./story/shell.module.css";
import styles from "./story/Problem.module.css";

export function ProblemAndDifference() {
  return (
    <Section
      id={sectionIds.problem}
      label="Problem And Difference"
      bare
      lines="bottom"
      className={shell.shell}
      innerClassName={shell.inner}
    >
      <GridFrame corners="bottom" />
      <div className={shell.content}>
        <SectionHeader
          className={shell.header}
          eyebrow={problem.eyebrow}
          title={
            <>
              {problem.titleLines[0]} <br />
              {problem.titleLines[1]}
            </>
          }
          description={problem.description}
        />

        <div className={styles.cards}>
          {problem.versions.map((version) =>
            version.kind === "chosen" ? (
              <article key={version.title} className={`${styles.cell} ${styles.cellChosen}`}>
                <div className={styles.surface}>
                  <ProblemArt kind={version.art} />
                  <VersionBody title={version.title} points={version.points} chosen />
                </div>
              </article>
            ) : (
              <article key={version.title} className={styles.cell}>
                <CornerBrackets />
                <ProblemArt kind={version.art} />
                <VersionBody title={version.title} points={version.points} />
              </article>
            ),
          )}
        </div>

      </div>
    </Section>
  );
}

function VersionBody({
  title,
  points,
  chosen = false,
}: {
  title: string;
  points: readonly string[];
  chosen?: boolean;
}) {
  return (
    <div className={styles.body}>
      <h3 className={`t-title-20 ${styles.title}`}>
        <span className={`${styles.iconBox} ${chosen ? styles.iconBoxDark : ""}`} aria-hidden="true">
          {chosen ? <CheckGlyph size={16} /> : <XGlyph size={16} />}
        </span>
        <span className="sr-only">{chosen ? "Chosen: " : "Set aside: "}</span>
        {title}
      </h3>
      <ul className={styles.points}>
        {points.map((point) => (
          <li key={point} className={styles.point}>
            {chosen ? <StarBullet className={styles.bullet} /> : <MinusGlyph size={18} className={styles.bullet} />}
            <span className="t-body-15">{point}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
