import type { Metadata } from "next";
import { Suspense } from "react";
import { PlaygroundView } from "@/components/app/playground/PlaygroundView";

export const metadata: Metadata = { title: "Playground" };

export default function PlaygroundPage() {
  // The form reads its prefill from the query string, which is only known in the browser.
  return (
    <Suspense>
      <PlaygroundView />
    </Suspense>
  );
}
