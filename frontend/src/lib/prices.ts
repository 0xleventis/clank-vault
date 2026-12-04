import { useQuery } from "@tanstack/react-query";
import { formatUnits, parseEther } from "viem";
import { DEXSCREENER_CHAIN, WETH } from "../chain";

const API = `https://api.dexscreener.com/tokens/v1/${DEXSCREENER_CHAIN}/`;

type Pair = {
  baseToken?: { address?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
};

export type Prices = {
  /** token (lowercase) -> USD price, from its most liquid pair. */
  usd: Map<string, number>;
  /** token (lowercase) -> USD liquidity of that pair. */
  liquidity: Map<string, number>;
  ethUsd: number | undefined;
};

/** USD prices from DexScreener for `tokens` (and ETH), refreshed every minute. Display only: never used on-chain. */
export function usePrices(tokens: readonly string[]) {
  const list = [...new Set(tokens.map((t) => t.toLowerCase()))].sort();
  return useQuery({
    queryKey: ["prices", DEXSCREENER_CHAIN, list.join(",")],
    enabled: list.length > 0,
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<Prices> => {
      const all = [WETH, ...list.filter((t) => t !== WETH)];
      const best = new Map<string, { usd: number; liq: number }>();
      for (let i = 0; i < all.length; i += 30) {
        const res = await fetch(API + all.slice(i, i + 30).join(","));
        if (!res.ok) continue;
        const pairs = (await res.json()) as Pair[];
        for (const p of Array.isArray(pairs) ? pairs : []) {
          const a = p.baseToken?.address?.toLowerCase();
          const usd = Number(p.priceUsd);
          const liq = p.liquidity?.usd ?? 0;
          if (!a || !(usd > 0)) continue;
          const cur = best.get(a);
          if (!cur || liq > cur.liq) best.set(a, { usd, liq });
        }
      }
      const usd = new Map<string, number>();
      const liquidity = new Map<string, number>();
      best.forEach((v, k) => {
        usd.set(k, v.usd);
        liquidity.set(k, v.liq);
      });
      return { usd, liquidity, ethUsd: usd.get(WETH) };
    },
  });
}

/** What `amount` of `token` is worth in ETH at today's price, or undefined if unknown. */
export function worthWei(prices: Prices | undefined, token: string, amount: bigint, decimals: number) {
  const usd = prices?.usd.get(token.toLowerCase());
  if (!prices?.ethUsd || !usd) return undefined;
  const eth = (Number(formatUnits(amount, decimals)) * usd) / prices.ethUsd;
  if (!Number.isFinite(eth) || eth <= 0) return undefined;
  return parseEther(eth.toFixed(18));
}

/**
 * Pool liquidity in USD when the position is too big for it to be sold near that price (worth more than a
 * quarter of the pool), else undefined. A thin pool is also easy to pump, which would make a listing look cheap.
 */
export function thinLiquidity(prices: Prices | undefined, token: string, worth: bigint | undefined) {
  if (!prices?.ethUsd || !worth) return undefined;
  const liq = prices.liquidity.get(token.toLowerCase()) ?? 0;
  const worthUsd = Number(formatUnits(worth, 18)) * prices.ethUsd;
  return worthUsd > liq / 4 ? liq : undefined;
}

export const usdText = (n: number) =>
  `$${n.toLocaleString(undefined, { notation: n >= 10_000 ? "compact" : "standard", maximumFractionDigits: n >= 100 ? 0 : 2 })}`;

/** Percent below today's value, e.g. 42 for a price 42% under worth; negative if above. */
export function discountPct(price: bigint, worth: bigint | undefined) {
  if (!worth || worth === 0n) return undefined;
  return Number(((worth - price) * 10_000n) / worth) / 100;
}
