/**
 * An Ollama model that runs in someone else's cloud, not on this machine (`glm-5.2:cloud`, `gpt-oss:120b-cloud`, or an
 * /api/tags entry with remote_host / remote_model). Never offered, never servable, never publishable: serving one
 * would resell a third party's cloud API under this node's name.
 */
export function isRemoteModel(name: string, entry?: { remote_host?: unknown; remote_model?: unknown } | null): boolean {
  if (entry && (entry.remote_host || entry.remote_model)) return true;
  const tag = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1).toLowerCase() : "";
  return tag === "cloud" || tag.endsWith("-cloud");
}
