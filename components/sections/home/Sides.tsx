/**
 * One market, three sides (anchor #use-cases): developers buy inference, providers sell it, model developers are paid
 * for every request. Copy in story/content.ts (docs/spec.md).
 */
import Link from "next/link";
import { useCases } from "@/components/sections/story/content";
import { sectionIds } from "@/lib/site";
import { SectionHead } from "./SectionHead";
import shell from "./shell.module.css";
import styles from "./Sides.module.css";

const links = [
  { label: "Quickstart", href: "/docs/quickstart" },
  { label: "Run a node", href: "/docs/run-a-node" },
  { label: "Claim a model", href: "/docs/claim-a-model" },
];

export function Sides() {
  return (
    <section className={shell.section} id={sectionIds.useCases} aria-labelledby="sides-title">
      <div className={shell.container}>
        <SectionHead id="sides-title" split="S05" label="Who it is for" title="One market, three sides" lede={useCases.descriptionLines.join(" ")} />
        <ol className={styles.sides}>
          {useCases.items.map((it, i) => (
            <li key={it.number}>
              <span className={styles.no}>{it.number}</span>
              <h3>{it.title}</h3>
              <p>{it.text}</p>
              <Link href={links[i]!.href} className={styles.link}>
                {links[i]!.label}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
