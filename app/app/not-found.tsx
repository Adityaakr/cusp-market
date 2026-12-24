import type { Metadata } from "next";
import { MiniLink } from "@/components/app/ui";
import styles from "@/components/app/NotFound.module.css";

export const metadata: Metadata = { title: "Not found" };

export default function AppNotFound() {
  return (
    <div className={styles.root}>
      <p className={styles.code}>[ 404 ]</p>
      <h1 className={styles.title}>This page is not in the app</h1>
      <p className={styles.text}>The address may be mistyped, or the page has moved. These are the places most people are looking for:</p>
      <div className={styles.links}>
        <MiniLink href="/app" solid>
          Developer overview
        </MiniLink>
        <MiniLink href="/app/playground">Playground</MiniLink>
        <MiniLink href="/app/models">Models</MiniLink>
        <MiniLink href="/app/provider">Run a node</MiniLink>
        <MiniLink href="/">Back to the site</MiniLink>
      </div>
      <p className={styles.hint}>Tip: press ⌘K and say where you want to go.</p>
    </div>
  );
}
