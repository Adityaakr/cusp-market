import type { Metadata } from "next";
import { DevelopersView } from "@/components/app/developers/DevelopersView";

export const metadata: Metadata = { title: "Model developers" };

export default function Page() {
  return <DevelopersView />;
}
