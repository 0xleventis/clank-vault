import { BaseError, formatEther, formatUnits } from "viem";

/** 1e18 attoUSD = $1. */
export function usd(atto: bigint): string {
  const cents = Number(atto / 10n ** 16n);
  return cents % 100 === 0 ? `$${(cents / 100).toLocaleString()}` : `$${(cents / 100).toFixed(2)}`;
}

/** Wei -> "0.00123 ETH" with sensible precision. */
export function eth(wei: bigint): string {
  const n = Number(formatEther(wei));
  if (n === 0) return "0 ETH";
  if (n < 0.0001) return "<0.0001 ETH";
  return `${n.toLocaleString(undefined, { maximumSignificantDigits: 4 })} ETH`;
}

export function amount(raw: bigint, decimals: number): string {
  const n = Number(formatUnits(raw, decimals));
  return n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 6 : 4 });
}

/** First useful line of a wallet / RPC error. */
export function errorText(e: unknown): string {
  if (e instanceof BaseError) {
    const msg = e.shortMessage || e.message;
    if (/user (rejected|denied)/i.test(msg)) return "You cancelled in your wallet.";
    return msg.split("\n")[0];
  }
  return e instanceof Error ? e.message.split("\n")[0] : String(e);
}

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Whole tokens, compact: 1.2M, 340K, 12. */
export function compactTokens(raw: bigint): string {
  const n = Number(formatUnits(raw, 18));
  return n.toLocaleString(undefined, { notation: "compact", maximumFractionDigits: 2 });
}

/** Keys held (raw tokens / key size), with up to 2 decimals for partial keys. */
export function keysText(raw: bigint, keySize: bigint): string {
  if (keySize === 0n) return "0";
  const hundredths = (raw * 100n) / keySize;
  const whole = hundredths / 100n;
  const frac = hundredths % 100n;
  return frac === 0n ? whole.toLocaleString() : `${whole.toLocaleString()}.${frac.toString().padStart(2, "0").replace(/0$/, "")}`;
}

export const pct = (n: number) => `${Number(n.toFixed(2))}%`;

/** Whole tokens with any decimals, compact: 1.2M, 340K, 12. */
export function compactUnits(raw: bigint, decimals: number): string {
  const n = Number(formatUnits(raw, decimals));
  return n.toLocaleString(undefined, { notation: "compact", maximumFractionDigits: 2 });
}
