/**
 * 404 page (Framer /404): "[ page not found ]", a 16rem "404", two lines of
 * copy and a button home, then the Final CTA. Server component; the motion
 * wrappers are the shared client <Appear>.
 */
import type { Metadata } from "next";
import { Appear } from "@/components/ui/Appear";
import { Button } from "@/components/ui/Button";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { FrameLines } from "@/components/sections/market/FrameLines";
import { FinalCta } from "@/components/sections/FinalCta";
import styles from "@/components/pages/NotFound.module.css";

export const metadata: Metadata = {
  title: "Page Not Found — CUSP",
  description: "The page you’re looking for could not be found. Return to the CUSP homepage.",
};

export default function NotFound() {
  return (
    <>
      <section aria-labelledby="not-found-title" className={styles.section}>
        <FrameLines />
        <div className={styles.content}>
          <div className={styles.title}>
            <div className={styles.top}>
              <Appear delay={0}>
                <Eyebrow>page not found</Eyebrow>
              </Appear>
              <Appear delay={0.1}>
                <h1 id="not-found-title" className={styles.code}>
                  404
                </h1>
              </Appear>
            </div>
            <Appear delay={0.1}>
              <p className={`t-body-18 ${styles.text}`}>
                This page doesn’t exist. <br />
                Head back to the homepage to see how CUSP claims work.
              </p>
            </Appear>
          </div>
          <Appear delay={0.2}>
            <Button href="/" variant="secondary">
              Back to Home Page
            </Button>
          </Appear>
        </div>
      </section>
      <FinalCta />
    </>
  );
}
