"use client";

/**
 * The devnet demo script from the product doc, as a checklist that ticks
 * itself off from the connected wallet's own activity.
 */
import { motion } from "motion/react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { useCuspQuery, useSigner } from "../cusp";
import { Panel, cx } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import styles from "./Market.module.css";

export function Lifecycle() {
  const signer = useSigner();
  const me = signer?.publicKey;
  const wallet = useWalletModal();
  const progress = useCuspQuery(
    async (c) => {
      if (!me) return null;
      const [provider, bids, receipts, asks, fills, activity] = await Promise.all([
        c.getProviderByOwner(me),
        c.listBids({ owner: me }),
        c.listReceipts({ owner: me, limit: 1 }),
        c.listAsks(),
        c.listFills(),
        c.listActivity(200),
      ]);
      const myBlocks = provider ? await c.listBlocks({ providerId: provider.id }) : [];
      return {
        register: Boolean(provider),
        auction: bids.length > 0 || myBlocks.length > 0,
        redeem: receipts.length > 0,
        resell: asks.some((a) => a.seller === me) || fills.some((f) => f.seller === me),
        slash: activity.some((a) => a.kind === "slash" && a.actor === me) || myBlocks.some((b) => b.status === "settled"),
      };
    },
    [me],
  );
  const p = progress.data;
  const steps = [
    { key: "register", title: "Register and bond", body: "Post a USDC bond and register an endpoint.", href: "/app/provider" },
    { key: "auction", title: "Auction a block", body: "List a block, or commit and reveal a sealed bid.", href: "/app#auctions" },
    { key: "redeem", title: "Redeem through an agent", body: "Open a channel and spend claims per request.", href: "/app/gateway" },
    { key: "resell", title: "Resell the remainder", body: "Offer unused claims on the resale board.", href: "/app/resale" },
    { key: "slash", title: "Miss a delivery and slash", body: "Settle a short block: refund plus a bond penalty.", href: "/app/provider" },
  ] as const;
  const done = p ? steps.filter((s) => p[s.key]).length : 0;

  return (
    <Panel
      className={styles.lifePanel}
      title={
        <>
          Devnet lifecycle <Badge variant="outline" mono>{done}/5</Badge>
        </>
      }
      subtitle="The five-step demo script. Each step ticks off from your wallet's activity."
    >
      <ol className={styles.steps}>
        {steps.map((s, i) => {
          const ok = Boolean(p?.[s.key]);
          return (
            <motion.li
              key={s.key}
              className={cx(styles.step, ok && styles.stepDone)}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ type: "tween", ease: [0.25, 1, 0.5, 1], duration: 0.5, delay: 0.1 + i * 0.05 }}
            >
              <span className={styles.stepMark} aria-hidden="true">
                {ok ? (
                  <motion.svg width="12" height="12" viewBox="0 0 12 12" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", bounce: 0.4 }}>
                    <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </motion.svg>
                ) : (
                  i + 1
                )}
              </span>
              <Link href={s.href} className={styles.stepText}>
                <span className={styles.stepTitle}>{s.title}</span>
                <span className={styles.stepBody}>{s.body}</span>
              </Link>
            </motion.li>
          );
        })}
      </ol>
      {!me ? (
        <button type="button" className={styles.lifeConnect} onClick={wallet.open}>
          Connect a wallet to start →
        </button>
      ) : null}
    </Panel>
  );
}
