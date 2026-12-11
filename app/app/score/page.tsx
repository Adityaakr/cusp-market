import { redirect } from "next/navigation";

/** The Score leaderboard moved to the providers page, which separates verified from self-reported facts. */
export default function Page() {
  redirect("/app/providers");
}
