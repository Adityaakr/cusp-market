import type { Metadata } from "next";
import { LeaderboardView } from "@/components/app/network/LeaderboardView";

export const metadata: Metadata = { title: "Leaderboard" };

export default function Page() {
  return <LeaderboardView />;
}
