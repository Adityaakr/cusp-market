/** /docs.md (rewritten here in next.config.ts): the docs index as markdown. */
import { docsIndexMarkdown, markdownHeaders } from "@/lib/cusp/doc-markdown";

export const dynamic = "force-static";

export function GET() {
  return new Response(docsIndexMarkdown(), { headers: markdownHeaders });
}
