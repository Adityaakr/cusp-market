import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocArticle, DocsShell } from "@/components/pages/DocPage";
import { docs } from "@/content/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return docs.map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const doc = docs.find((d) => d.slug === slug);
  return doc ? { title: `${doc.title} — CUSP docs`, description: doc.description } : {};
}

export default async function DocRoute({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = docs.find((d) => d.slug === slug);
  if (!doc) notFound();
  return (
    <DocsShell title={doc.title} description={doc.description} active={doc.slug}>
      <DocArticle blocks={doc.blocks} widgets={doc.widgets} />
    </DocsShell>
  );
}
