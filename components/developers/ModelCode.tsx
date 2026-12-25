"use client";

/** A code window whose samples follow the model picker. Samples that name no model get no picker. */
import { CodeWindow, type CodeSample } from "@/components/ui/code/CodeWindow";
import { ModelBar } from "./ModelBar";
import { useCatalogue, useModelChoice } from "./model-choice";
import { forModel, markFor, mcpWith, takesModel, thinkingIn } from "./model-samples";
import styles from "./ModelBar.module.css";

export function ModelCode({ samples, title, lineNumbers, fit, className }: { samples: CodeSample[]; title?: string; lineNumbers?: boolean; fit?: boolean; className?: string }) {
  const choice = useModelChoice(useCatalogue());
  if (!samples.some(takesModel)) return <CodeWindow samples={samples} title={title} lineNumbers={lineNumbers} fit={fit} className={className} />;
  const shown = samples.map((s) => {
    if (!takesModel(s)) return { ...s, code: mcpWith(s.code, choice.id) };
    const code = forModel(s.code, choice.id, choice.thinking);
    return { ...s, code, ...(s.mark ? { mark: markFor(code) } : {}) };
  });
  const takesNow = (_: CodeSample, i: number) => takesModel(samples[i]!);
  return (
    <div className={[styles.stack, className].filter(Boolean).join(" ")}>
      <ModelBar choice={choice} code={thinkingIn(shown.find(takesNow)?.code ?? "")} />
      <CodeWindow samples={shown} title={title} lineNumbers={lineNumbers} fit={fit} />
    </div>
  );
}
