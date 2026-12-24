/**
 * The model the code samples use, shared by the docs, /agents and the app. It starts as the fastest live model that
 * answers without thinking first; a reader's pick is remembered across samples, pages and visits, and used while that
 * model is live. The server and the first render use the static example model, so hydration always matches.
 */
import { useSyncExternalStore } from "react";
import { hasThinkingSwitch } from "@cusp/sdk/thinking";
import type { ApiModel } from "@/lib/cusp/api-types";
import { liveModels, pickLiveModel } from "@/lib/cusp/live-model";
import { autoModel } from "./samples";
import { apiBase } from "@/lib/site";

const KEY = "cusp.code.model";
let pick: string | null | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());

function readPick(): string | null {
  if (pick !== undefined) return pick;
  try {
    pick = window.localStorage.getItem(KEY);
  } catch {
    pick = null;
  }
  return pick;
}

function subscribePick(fn: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    pick = undefined;
    fn();
  };
  listeners.add(fn);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

export function rememberModel(id: string) {
  pick = id;
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    /* storage refused: the pick lasts for this visit */
  }
  tell();
}

/** How a model thinks: not at all, unless told not to (Qwen3), always (gpt-oss), or any of these (cusp/auto). */
export type Thinking = "never" | "switch" | "always" | "auto";
export const thinkingOf = (m: Pick<ApiModel, "id" | "cusp"> | null | undefined): Thinking => (m?.id === autoModel ? "auto" : !m?.cusp?.supports?.reasoning ? "never" : hasThinkingSwitch(m.id) ? "switch" : "always");

export interface ModelChoice {
  id: string;
  /** Null until the catalogue is read, or when it could not be. */
  model: ApiModel | null;
  /** What the picker offers: every live model, and Auto. */
  options: ApiModel[];
  thinking: Thinking;
}

export function chooseModel(models: ApiModel[] | null | undefined, remembered: string | null): ModelChoice {
  const live = liveModels(models);
  const options = live.length ? [...(models ?? []).filter((m) => m.id === autoModel), ...live] : [];
  const id = options.some((m) => m.id === remembered) ? remembered! : pickLiveModel(models);
  const model = options.find((m) => m.id === id) ?? null;
  return { id, model, options, thinking: thinkingOf(model) };
}

/** The current choice among `models` (GET /v1/models). */
export function useModelChoice(models: ApiModel[] | null | undefined): ModelChoice {
  return chooseModel(models, useSyncExternalStore(subscribePick, readPick, () => null));
}

/* The site's catalogue: one request per page load, shared by every sample on the page. The app has its own (useQuery). */
let catalogue: ApiModel[] | null = null;
let asked = false;
const waiting = new Set<() => void>();

function subscribeCatalogue(fn: () => void) {
  waiting.add(fn);
  if (!asked) {
    asked = true;
    fetch(`${apiBase}/v1/models`)
      .then((r) => (r.ok ? (r.json() as Promise<{ data: ApiModel[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((r) => {
        catalogue = r.data;
        waiting.forEach((f) => f());
      })
      // The samples keep the static example model; the next page load asks again.
      .catch(() => {
        asked = false;
      });
  }
  return () => {
    waiting.delete(fn);
  };
}

export function useCatalogue(): ApiModel[] | null {
  return useSyncExternalStore(
    subscribeCatalogue,
    () => catalogue,
    () => null,
  );
}
