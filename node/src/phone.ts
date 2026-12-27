/**
 * A node on a phone (Android, in Termux) serves only when it is safe for the phone: while charging, on Wi-Fi, and with
 * the battery below a temperature. Conditions come from Termux:API (`termux-battery-status`,
 * `termux-wifi-connectioninfo`). When they cannot be read, the node does not serve: it says how to install Termux:API.
 * The runner checks the gate with the engine and withdraws the models while it is shut, so requests already running
 * finish and no new ones arrive.
 */
import { execFile } from "node:child_process";

export interface PhonePolicy {
  /** Serve only while the phone is charging. */
  whileCharging: boolean;
  /** Serve only on Wi-Fi, never on mobile data. */
  onWifi: boolean;
  /** Stop serving when the battery is hotter than this, in degrees Celsius. */
  maxBatteryTempC: number;
}

export const DEFAULT_PHONE_POLICY: PhonePolicy = { whileCharging: true, onWifi: true, maxBatteryTempC: 40 };

/** A phone serves one request at a time, with a short context, so it stays cool and usable. */
export const PHONE_CAPACITY = 1;
export const PHONE_MAX_CONTEXT = 4096;
export const PHONE_MAX_OUTPUT = 2048;

export interface PhoneConditions {
  /** null when Termux:API did not answer. */
  charging: boolean | null;
  batteryPercent: number | null;
  batteryTempC: number | null;
  wifi: boolean | null;
}

export type RunJson = (cmd: string) => Promise<unknown>;

const runJson: RunJson = (cmd) =>
  new Promise((resolve) => {
    execFile(cmd, [], { timeout: 8_000, maxBuffer: 1 << 16 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        resolve(JSON.parse(String(stdout)));
      } catch {
        resolve(null);
      }
    });
  });

/** Read battery and Wi-Fi from Termux:API. */
export async function readPhoneConditions(run: RunJson = runJson): Promise<PhoneConditions> {
  const [b, w] = await Promise.all([run("termux-battery-status"), run("termux-wifi-connectioninfo")]);
  const bat = b && typeof b === "object" ? (b as { status?: string; plugged?: string; percentage?: number; temperature?: number }) : null;
  const wifi = w && typeof w === "object" ? (w as { supplicant_state?: string; ip?: string }) : null;
  return {
    charging: bat ? bat.status === "CHARGING" || bat.status === "FULL" || (typeof bat.plugged === "string" && bat.plugged !== "UNPLUGGED") : null,
    batteryPercent: typeof bat?.percentage === "number" ? bat.percentage : null,
    batteryTempC: typeof bat?.temperature === "number" ? bat.temperature : null,
    wifi: wifi ? wifi.supplicant_state === "COMPLETED" && !!wifi.ip && wifi.ip !== "0.0.0.0" : null,
  };
}

/** Whether the phone may serve now, and in plain words why not. */
export function phoneGate(p: PhonePolicy, c: PhoneConditions): { ok: boolean; reason: string } {
  const api = "install Termux:API (the app, and `pkg install termux-api`) so the node can check";
  if (p.whileCharging) {
    if (c.charging === null) return { ok: false, reason: `${api} that the phone is charging` };
    if (!c.charging) return { ok: false, reason: "the phone is not charging" };
  }
  if (p.onWifi) {
    if (c.wifi === null) return { ok: false, reason: `${api} that the phone is on Wi-Fi` };
    if (!c.wifi) return { ok: false, reason: "the phone is not on Wi-Fi" };
  }
  if (c.batteryTempC === null) return { ok: false, reason: `${api} the battery temperature` };
  if (c.batteryTempC > p.maxBatteryTempC) return { ok: false, reason: `the battery is at ${c.batteryTempC.toFixed(1)} °C, above ${p.maxBatteryTempC} °C` };
  return { ok: true, reason: `charging${c.batteryPercent !== null ? ` at ${c.batteryPercent}%` : ""}, on Wi-Fi, battery ${c.batteryTempC.toFixed(1)} °C` };
}

/** Is this node running on Android (Termux)? */
export function onAndroid(platform: string = process.platform, env: Record<string, string | undefined> = process.env): boolean {
  return platform === "android" || !!env.TERMUX_VERSION || /com\.termux/.test(env.PREFIX ?? "");
}
