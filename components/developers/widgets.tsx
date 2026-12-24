"use client";

/** The live panels a docs page or the hub can place by name (DocWidget in content/docs.ts). The receipt panel brings
 *  signature code with it, so it loads on its own, after the page. */
import dynamic from "next/dynamic";
import type { DocWidget } from "@/content/docs";
import { CostTable } from "./CostTable";
import { LiveCatalogue } from "./LiveCatalogue";
import { PayFlow } from "./PayFlow";
import styles from "./Developers.module.css";

const ReceiptLab = dynamic(() => import("./ReceiptLab").then((m) => m.ReceiptLab), {
  ssr: false,
  loading: () => <div className={styles.labPlaceholder} aria-busy="true" />,
});

export function Widget({ name }: { name: DocWidget }) {
  if (name === "catalogue") return <LiveCatalogue />;
  if (name === "cost") return <CostTable />;
  if (name === "receipt") return <ReceiptLab />;
  return <PayFlow kind={name} />;
}
