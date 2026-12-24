import type { Metadata } from "next";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";
import { ProvidersPage } from "@/components/providers/ProvidersPage";
import { Button } from "@/components/ui/Button";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Run a node",
  description: "Serve open models from your Mac, your GPU or a rented one, and earn the price you post for every token. What it earns, what it needs, and three ways to start.",
  alternates: { canonical: "/providers" },
};

export default function Page() {
  return (
    <>
      <PageHeader
        label="Providers"
        title="Your machine, your price"
        description="Serve open models from a Mac, a GPU or a rented one. You post a price per token and are credited after every checked answer. No listing process and no open port."
        aside={
          <div className={styles.actions}>
            <Button href="/app/provider" arrow>
              Set up a node
            </Button>
            <Button href="#earn" variant="secondary">
              See what it earns
            </Button>
          </div>
        }
      />
      <PageBody>
        <ProvidersPage />
      </PageBody>
    </>
  );
}
