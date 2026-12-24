/** /docs/<page>.md (rewritten here in next.config.ts): one docs page as markdown, prerendered for every page. */
import { docs } from "@/content/docs";
import { docMarkdown, markdownHeaders } from "@/lib/cusp/doc-markdown";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return docs.map((d) => ({ slug: d.slug }));
}

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const doc = docs.find((d) => d.slug === slug);
  if (!doc) return new Response("not found\n", { status: 404, headers: { "content-type": "text/plain" } });
  return new Response(docMarkdown(doc), { headers: markdownHeaders });
}
