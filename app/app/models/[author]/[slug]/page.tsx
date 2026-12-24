import type { Metadata } from "next";
import { ModelView } from "@/components/app/models/ModelView";
import { SHELL_ID } from "@/lib/cusp/route-id";

export const metadata: Metadata = { title: "Model" };

// One prerendered shell serves every model: next.config.ts rewrites /app/models/<author>/<slug> here and the page
// reads the id from the URL in the browser.
export function generateStaticParams() {
  return [{ author: SHELL_ID, slug: SHELL_ID }];
}

export default function ModelPage() {
  return <ModelView />;
}
