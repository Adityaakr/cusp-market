import type { Metadata } from "next";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";
import { ModelCatalogue } from "@/components/providers/ModelCatalogue";
import { Button } from "@/components/ui/Button";
import styles from "../page.module.css";

export const metadata: Metadata = {
  title: "Models providers can serve",
  description: "Every model a CUSP node can serve as a pinned build, from 1B models for a laptop to data-centre models, with what each needs and whether it fits your machine.",
  alternates: { canonical: "/providers/models" },
};

export default function Page() {
  return (
    <>
      <PageHeader
        label="Providers"
        title="Models you can serve"
        description="Each model below is a pinned build that buyers ask for by name. Tell us your machine to see which ones fit, what they download, and which engines run them."
        aside={
          <div className={styles.actions}>
            <Button href="/app/provider" arrow>
              Set up a node
            </Button>
            <Button href="/providers" variant="secondary">
              Run a node
            </Button>
          </div>
        }
      />
      <PageBody>
        <ModelCatalogue />
      </PageBody>
    </>
  );
}
