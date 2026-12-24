import type { Metadata } from "next";
import { KeysView } from "@/components/app/account/KeysView";

export const metadata: Metadata = { title: "API keys" };

export default function Page() {
  return <KeysView />;
}
