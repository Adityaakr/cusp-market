"use client";

/** The receipt panel with its proof steps. It brings signature code with it, so it loads on its own, after the page. */
import dynamic from "next/dynamic";
import styles from "./Verification.module.css";

const ReceiptLab = dynamic(() => import("@/components/developers/ReceiptLab").then((m) => m.ReceiptLab), {
  ssr: false,
  loading: () => <div className={styles.labPlaceholder} aria-busy="true" />,
});

export function Lab() {
  return <ReceiptLab proof />;
}
