import type { Metadata } from "next";
import { ScoreView } from "@/components/app/score/ScoreView";

export const metadata: Metadata = { title: "CUSP Score" };

export default function Page() {
  return <ScoreView />;
}
