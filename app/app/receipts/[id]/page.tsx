import type { Metadata } from "next";
import { ReceiptView } from "@/components/app/account/ReceiptView";
import { SHELL_ID } from "@/lib/cusp/route-id";

export const metadata: Metadata = { title: "Receipt" };

// One prerendered shell serves every receipt: next.config.ts rewrites /app/receipts/<id> here.
export function generateStaticParams() {
  return [{ id: SHELL_ID }];
}

export default function ReceiptPage() {
  return <ReceiptView />;
}
