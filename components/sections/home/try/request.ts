/**
 * The demo request, built the same way on the server (app/api/try/route.ts, which sends it) and in the browser
 * (which hashes it to check the receipt's request hash). Nothing else goes in the body.
 */
export const DEMO_MAX_TOKENS = 200;
export const DEMO_PROMPT_MAX = 400;

export function demoRequest(model: string, prompt: string) {
  return {
    model,
    messages: [{ role: "user", content: prompt }],
    max_tokens: DEMO_MAX_TOKENS,
  };
}
