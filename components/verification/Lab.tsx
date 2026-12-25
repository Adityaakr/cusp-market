"use client";

/** The receipt panels. They bring signature code with them, so they load on their own, after the page. */
import dynamic from "next/dynamic";
import styles from "./Verification.module.css";

const ReceiptLab = dynamic(() => import("@/components/developers/ReceiptLab").then((m) => m.ReceiptLab), {
  ssr: false,
  loading: () => <div className={styles.labPlaceholder} aria-busy="true" />,
});

const AnswerCheckPanel = dynamic(() => import("./AnswerCheck").then((m) => m.AnswerCheck), {
  ssr: false,
  loading: () => <div className={styles.answerPlaceholder} aria-busy="true" />,
});

export function Lab() {
  return <ReceiptLab proof />;
}

/** "Check an answer": paste a request id or a receipt; it brings the SDK's verify, so it loads on its own too. */
export function AnswerLab() {
  return <AnswerCheckPanel />;
}
