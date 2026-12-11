import type { Metadata } from "next";
import { BlockView } from "@/components/app/block/BlockView";

export const metadata: Metadata = { title: "Block" };

export default async function BlockPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BlockView id={id} />;
}
