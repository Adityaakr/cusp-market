/** Counted referrals as records on the referrers' registry entries: one each, however often this runs. */
import { outcomeBytes, type CuspOutcome, type RegistryEvent } from "@cusp/sdk/agent-registry";

/** One row of GET /v1/referrals/records. */
export interface ReferralRecord {
  invitee: string;
  referrer: string;
  /** The referrer's own registry entry, once it linked one. */
  asset: string | null;
  outcome: string;
  signature: string | null;
}

export interface MirrorDeps {
  attestor: string;
  ownerOf(asset: string): Promise<string | null>;
  events(asset: string): Promise<RegistryEvent[]>;
  uri(outcome: CuspOutcome): string;
  write(asset: string, outcome: CuspOutcome): Promise<string>;
  report(body: { invitee: string; asset: string; signature: string }): Promise<unknown>;
}

export type MirrorResult = { invitee: string; referrer: string; asset: string | null; signature: string | null; state: "written" | "skipped"; why?: string };

export async function mirrorReferrals(records: ReferralRecord[], d: MirrorDeps): Promise<MirrorResult[]> {
  const out: MirrorResult[] = [];
  for (const r of records) {
    if (r.signature) continue;
    const skip = (why: string) => void out.push({ invitee: r.invitee, referrer: r.referrer, asset: r.asset, signature: null, state: "skipped", why });
    if (!r.asset) {
      skip("the referrer has not linked a registry entry");
      continue;
    }
    const o = JSON.parse(r.outcome) as CuspOutcome;
    if (o.kind !== "referral" || o.cuspProvider !== r.referrer || o.invited !== r.invitee || new TextDecoder().decode(outcomeBytes(o)) !== r.outcome) {
      skip("the gateway's record does not describe this referral");
      continue;
    }
    if ((await d.ownerOf(r.asset)) !== r.referrer) {
      skip("the entry does not belong to the referrer on chain");
      continue;
    }
    // Written on an earlier run that stopped before the gateway heard of it: never a second record.
    const uri = d.uri(o);
    if ((await d.events(r.asset)).some((e) => e.kind === "feedback" && e.client === d.attestor && e.feedbackUri === uri)) {
      skip("already on chain: report its signature to the gateway");
      continue;
    }
    const signature = await d.write(r.asset, o);
    out.push({ invitee: r.invitee, referrer: r.referrer, asset: r.asset, signature, state: "written" });
    await d.report({ invitee: r.invitee, asset: r.asset, signature });
  }
  return out;
}
