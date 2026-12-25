import type { Metadata } from "next";
import { ReferralBoardView } from "@/components/app/network/ReferralBoardView";

export const metadata: Metadata = { title: "Referrals leaderboard" };

export default function Page() {
  return <ReferralBoardView />;
}
