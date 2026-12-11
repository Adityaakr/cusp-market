/**
 * Problem And Difference section (template section Ek6zK8wJs), rebuilt for CUSP.
 * Header and the three version cards use the CUSP Framer project's copy; the evidence row
 * below them adds the product doc's three problem statements, each with its sourced figure.
 */
import { CornerBrackets } from "@/components/ui/Card";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { Appear } from "@/components/ui/Appear";
import { sectionIds } from "@/lib/site";
import { problem } from "./story/content";
import { CheckGlyph, GridFrame, MinusGlyph, StarBullet, XGlyph } from "./story/parts";
import shell from "./story/shell.module.css";
import styles from "./story/Problem.module.css";

export function ProblemAndDifference() {
  return (
    <Section
      id={sectionIds.problem}
      label="Problem And Difference"
      bare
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
                  <span className={`${styles.iconBox} ${styles.iconBoxDark}`} aria-hidden="true">
                    <CheckGlyph size={20} />
                  </span>
                  <VersionBody title={version.title} points={version.points} chosen />
                </div>
              </article>
            ) : (
              <article key={version.title} className={styles.cell}>
                <CornerBrackets />
                <span className={styles.iconBox} aria-hidden="true">
                  <XGlyph size={20} />
                </span>
                <VersionBody title={version.title} points={version.points} />
              </article>
            ),
          )}
        </div>

        <div className={styles.evidence}>
          <Appear y={20}>
            <Eyebrow className={styles.evidenceLabel}>{problem.evidenceLabel}</Eyebrow>
          </Appear>
          <ul className={styles.evidenceRow}>
            {problem.evidence.map((item, i) => (
              <Appear as="li" key={item.who} y={40} delay={i * 0.1} className={styles.evidenceCell}>
                <CornerBrackets />
                <h3 className={`t-title-20 ${styles.evidenceWho}`}>{item.who}</h3>
                <p className={`t-body-15 ${styles.evidenceFact}`}>{item.fact}</p>
                <p className={`t-body-12 ${styles.evidenceSource}`}>{item.source}</p>
              </Appear>
            ))}
          </ul>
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
