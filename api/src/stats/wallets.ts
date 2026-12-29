/** Which wallet app people sign in with: kept per wallet and UTC day, published only as counts (GET /v1/stats). */
import { z } from "zod";

import type { WalletType } from "../../../lib/cusp/stats-types";

export type { WalletType };
export const WALLET_TYPES = ["phantom", "solflare", "backpack", "nightly", "passkey", "browser", "email", "other"] as const satisfies readonly WalletType[];

/** What the page says it signed with. A missing or unknown name is "other": it never stops a sign-in. */
export const walletTypeSchema = z.enum(WALLET_TYPES).catch("other");

export async function recordSignin(db: D1Database, account: string, type: WalletType, now: number): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO wallet_signins (day, account, wallet_type) VALUES (?, ?, ?)").bind(new Date(now).toISOString().slice(0, 10), account, type).run();
}
