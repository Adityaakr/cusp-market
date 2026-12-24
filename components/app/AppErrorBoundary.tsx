"use client";

/**
 * If anything in the app throws while rendering, show a way out instead of a dead page: reload, or reset what this
 * browser saved for CUSP (wallet choice, session, local key) and reload. /app?reset=1 does the same before render.
 */
import { Component, type ReactNode } from "react";

export function resetCuspStorage() {
  try {
    for (const k of Object.keys(window.localStorage)) if (k.startsWith("cusp.") && k !== "cusp.api.url") window.localStorage.removeItem(k);
    for (const k of Object.keys(window.sessionStorage)) if (k.startsWith("cusp.")) window.sessionStorage.removeItem(k);
  } catch {
    /* storage unavailable: nothing to clear */
  }
}

/** Runs before the app renders: /app?reset=1 clears CUSP's saved data in this browser, then drops the parameter. */
export const RESET_SCRIPT = `(function(){try{var u=new URL(location.href);if(u.searchParams.get("reset")!=="1")return;Object.keys(localStorage).forEach(function(k){if(k.indexOf("cusp.")===0&&k!=="cusp.api.url")localStorage.removeItem(k)});Object.keys(sessionStorage).forEach(function(k){if(k.indexOf("cusp.")===0)sessionStorage.removeItem(k)});u.searchParams.delete("reset");history.replaceState(null,"",u.pathname+u.search+u.hash)}catch(e){}})();`;

export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("CUSP app error:", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" style={{ maxWidth: 560, margin: "15vh auto", padding: "0 24px", fontFamily: "var(--font-sans, system-ui)", color: "var(--ink, #111)" }}>
        <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>The app hit a problem</h1>
        <p style={{ margin: "0 0 20px", lineHeight: 1.5 }}>Reload to try again. If it happens again, reset what this browser saved for CUSP: you sign in once more, and nothing on your account changes.</p>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <button type="button" onClick={() => window.location.reload()} style={{ padding: "10px 16px", border: "1px solid currentColor", background: "transparent", cursor: "pointer", font: "inherit" }}>
            Reload
          </button>
          <button
            type="button"
            onClick={() => {
              resetCuspStorage();
              window.location.reload();
            }}
            style={{ padding: "10px 16px", border: "1px solid currentColor", background: "transparent", cursor: "pointer", font: "inherit" }}
          >
            Reset CUSP data in this browser
          </button>
        </div>
        <p style={{ marginTop: 20, fontSize: 12, opacity: 0.7, fontFamily: "var(--font-mono, monospace)" }}>{this.state.error.message.slice(0, 200)}</p>
      </div>
    );
  }
}
