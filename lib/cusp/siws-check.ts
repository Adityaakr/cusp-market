/**
 * Checks a Sign In With Solana message before a wallet built into this app signs it. The gateway's challenge has a
 * fixed shape (api/src/auth/tokens.ts makeChallenge); a message that names another site, another account, carries a
 * different statement, has expired or adds lines is refused, so a misconfigured or hostile gateway cannot get the
 * built-in wallet to sign something else. Returns null when the message is fine, or the reason it is not.
 */
const CHAINS = new Set(["mainnet", "devnet", "testnet", "localnet"]);
const MAX_TTL_S = 60 * 60;
const CLOCK_SKEW_S = 10 * 60;

export function checkSignInMessage(text: string, expect: { address: string; host: string; now?: number }): string | null {
  const now = expect.now ?? Math.floor(Date.now() / 1000);
  const lines = text.split("\n");
  if (lines.length !== 11) return "This is not a CUSP sign-in message.";
  const [head, address, blank1, statement, blank2, uri, version, chain, nonce, issued, expires] = lines;
  if (head !== `${expect.host} wants you to sign in with your Solana account:`) {
    const named = head.endsWith(" wants you to sign in with your Solana account:") ? head.slice(0, head.indexOf(" ")) : "an unknown site";
    return `The sign-in message is for ${named}, not ${expect.host}.`;
  }
  if (address !== expect.address) return "The sign-in message names a different account.";
  if (blank1 !== "" || blank2 !== "" || statement !== "Sign in to CUSP.") return "The sign-in message has an unexpected statement.";
  if (!uri.startsWith("URI: ")) return "The sign-in message has no URI.";
  try {
    if (new URL(uri.slice(5)).host !== expect.host) return "The sign-in message's URI is for another site.";
  } catch {
    return "The sign-in message's URI is not a valid address.";
  }
  if (version !== "Version: 1") return "The sign-in message has an unknown version.";
  if (!chain.startsWith("Chain ID: ") || !CHAINS.has(chain.slice(10))) return "The sign-in message names an unknown chain.";
  if (!/^Nonce: [1-9A-HJ-NP-Za-km-z]{8,64}$/.test(nonce)) return "The sign-in message has no valid nonce.";
  if (!issued.startsWith("Issued At: ") || !expires.startsWith("Expiration Time: ")) return "The sign-in message has no validity window.";
  const at = Date.parse(issued.slice(11)) / 1000;
  const exp = Date.parse(expires.slice(17)) / 1000;
  if (!Number.isFinite(at) || !Number.isFinite(exp)) return "The sign-in message's times are not valid.";
  if (at > now + CLOCK_SKEW_S || at < now - MAX_TTL_S - CLOCK_SKEW_S) return "The sign-in message was not issued just now.";
  if (exp <= now) return "The sign-in message has expired.";
  if (exp <= at || exp - at > MAX_TTL_S) return "The sign-in message's validity window is too long.";
  return null;
}
