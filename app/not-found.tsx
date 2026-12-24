/** 404: the page header in the shared style, a way home and to the docs, then the closing band. */
import type { Metadata } from "next";
import { Button } from "@/components/ui/Button";
import { ClosingBand } from "@/components/pages/ClosingBand";
import styles from "@/components/pages/NotFound.module.css";

export const metadata: Metadata = {
  title: "Page Not Found — CUSP",
  description: "The page you’re looking for could not be found. Return to the CUSP homepage.",
};

export default function NotFound() {
  return (
    <>
      <section aria-labelledby="not-found-title" className={styles.section}>
        <div className={styles.inner}>
          <p className={styles.label}>Error 404</p>
          <h1 id="not-found-title" className={styles.title}>
            No page here
          </h1>
          <p className={styles.text}>The address may be mistyped, or the page has moved. The home page and the docs are good places to start.</p>
          <div className={styles.actions}>
            <Button href="/" variant="primary" arrow>
              Home page
            </Button>
            <Button href="/docs" variant="secondary">
              Read the docs
            </Button>
          </div>
        </div>
      </section>
      <ClosingBand />
    </>
  );
}
