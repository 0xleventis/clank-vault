import { useMemo } from "react";
import type { Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { marketAbi, vaultAbi } from "../abis";
import { sablierAbi, tokenAbi } from "../extAbis";
import { MARKET, VAULT, sablierByAddress } from "../contracts";
import { appChain } from "../chain";
import { useLocks } from "./locks";

/** Matches ClankVaultMarket.Status. */
export const STATUS = { None: 0, Open: 1, Sold: 2, Cancelled: 3 } as const;
export const FEE_BPS = 1_000n;

export type Position = {
  kind: "vault" | "sablier";
  collection: Address;
  assetId: bigint;
  token: Address;
  symbol: string;
  name: string;
  image: string;
  decimals: number;
  /** Tokens the buyer receives (still locked, plus anything already unlocked inside the position). */
  amount: bigint;
  start: number;
  end: number;
  vesting: boolean;
  /** Vault lock of a coin whose dividends are paid in ETH: keeps earning for the buyer. */
  earnsEth: boolean;
  /** "Clank Vault" or "Sablier v4.0". */
  source: string;
  /** In-app page (vault locks) or the Sablier app. */
  href: string;
  external: boolean;
};

export type ListingView = {
  id: bigint;
  seller: Address;
  price: bigint;
  status: number;
  listedAt: number;
  position?: Position;
};

type RawListing = {
  seller: Address;
  collection: Address;
  assetId: bigint;
  price: bigint;
  status: number;
  listedAt: bigint;
  buyer: Address;
  baseWithdrawn: bigint;
};

/** Every open listing with its position details, refreshed every 20 s. */
export function useOpenListings() {
  const { data: ids, isLoading: idsLoading } = useReadContract({
    address: MARKET,
    abi: marketAbi,
    functionName: "openListings",
    args: [0n, 300n],
    chainId: appChain.id,
    query: { enabled: !!MARKET, refetchInterval: 20_000 },
  });
  const { listings, isLoading } = useListings(ids);
  return { listings, isLoading: !!MARKET && (idsLoading || isLoading) };
}

/** Listings by id, with each position resolved (vault lock or Sablier stream) and its token's details. */
export function useListings(ids: readonly bigint[] | undefined) {
  const list = ids ?? [];
  const { data: rawData, isLoading } = useReadContracts({
    allowFailure: false,
    contracts: list.map((id) => ({ address: MARKET!, abi: marketAbi, functionName: "getListing", args: [id], chainId: appChain.id }) as const),
    query: { enabled: !!MARKET && list.length > 0, refetchInterval: 20_000 },
  });
  const raw = rawData as RawListing[] | undefined;

  // Vault locks
  const lockIds = useMemo(
    () => (raw ?? []).filter((r) => r.collection.toLowerCase() === VAULT?.toLowerCase()).map((r) => r.assetId),
    [raw],
  );
  const { locks } = useLocks(lockIds.length ? lockIds : undefined);
  const lockTokens = useMemo(() => [...new Set(locks.map((l) => l.token))], [locks]);
  const { data: pools } = useReadContracts({
    allowFailure: true,
    contracts: lockTokens.map((t) => ({ address: VAULT!, abi: vaultAbi, functionName: "pools", args: [t], chainId: appChain.id }) as const),
    query: { enabled: !!VAULT && lockTokens.length > 0, staleTime: 300_000 },
  });

  // Sablier streams
  const streams = useMemo(() => (raw ?? []).filter((r) => sablierByAddress(r.collection)), [raw]);
  const { data: sab } = useReadContracts({
    allowFailure: true,
    contracts: streams.flatMap((r) => [
      ({ address: r.collection, abi: sablierAbi, functionName: "getUnderlyingToken", args: [r.assetId], chainId: appChain.id }) as const,
      ({ address: r.collection, abi: sablierAbi, functionName: "getDepositedAmount", args: [r.assetId], chainId: appChain.id }) as const,
      ({ address: r.collection, abi: sablierAbi, functionName: "getRefundedAmount", args: [r.assetId], chainId: appChain.id }) as const,
      ({ address: r.collection, abi: sablierAbi, functionName: "getStartTime", args: [r.assetId], chainId: appChain.id }) as const,
      ({ address: r.collection, abi: sablierAbi, functionName: "getEndTime", args: [r.assetId], chainId: appChain.id }) as const,
    ]),
    query: { enabled: streams.length > 0, refetchInterval: 60_000 },
  });
  const streamTokens = useMemo(() => {
    const s = new Set<Address>();
    streams.forEach((_, i) => {
      const t = sab?.[i * 5]?.result as Address | undefined;
      if (t) s.add(t);
    });
    return [...s];
  }, [streams, sab]);
  const { data: meta } = useReadContracts({
    allowFailure: true,
    contracts: streamTokens.flatMap((t) => [
      ({ address: t, abi: tokenAbi, functionName: "symbol", chainId: appChain.id }) as const,
      ({ address: t, abi: tokenAbi, functionName: "name", chainId: appChain.id }) as const,
      ({ address: t, abi: tokenAbi, functionName: "decimals", chainId: appChain.id }) as const,
      ({ address: t, abi: tokenAbi, functionName: "extraMetadata", args: ["image"], chainId: appChain.id }) as const,
    ]),
    query: { enabled: streamTokens.length > 0, staleTime: 300_000 },
  });

  const listings = useMemo<ListingView[]>(() => {
    if (!raw) return [];
    const nativeOf = new Map<string, boolean>();
    lockTokens.forEach((t, i) => {
      const r = pools?.[i]?.result as readonly unknown[] | undefined;
      nativeOf.set(t.toLowerCase(), !!r?.[2]);
    });
    const metaOf = new Map<string, { symbol: string; name: string; decimals: number; image: string }>();
    streamTokens.forEach((t, i) => {
      metaOf.set(t.toLowerCase(), {
        symbol: (meta?.[i * 4]?.result as string | undefined) ?? "…",
        name: (meta?.[i * 4 + 1]?.result as string | undefined) ?? "",
        decimals: Number((meta?.[i * 4 + 2]?.result as number | undefined) ?? 18),
        image: (meta?.[i * 4 + 3]?.result as string | undefined) ?? "",
      });
    });

    return list.map((id, i) => {
      const r = raw[i];
      const base: ListingView = {
        id,
        seller: r.seller,
        price: r.price,
        status: Number(r.status),
        listedAt: Number(r.listedAt),
      };
      const s = sablierByAddress(r.collection);
      if (!s) {
        const l = locks.find((x) => x.id === r.assetId);
        if (!l) return base;
        base.position = {
          kind: "vault",
          collection: r.collection,
          assetId: r.assetId,
          token: l.token,
          symbol: l.symbol,
          name: l.name,
          image: l.image,
          decimals: 18,
          amount: l.amount - l.released,
          start: l.start,
          end: l.end,
          vesting: l.vesting,
          earnsEth: nativeOf.get(l.token.toLowerCase()) ?? false,
          source: "Clank Vault",
          href: `#/v/${r.assetId}`,
          external: false,
        };
        return base;
      }
      const k = streams.indexOf(r) * 5;
      const token = sab?.[k]?.result as Address | undefined;
      if (!token) return base;
      const deposited = (sab?.[k + 1]?.result as bigint | undefined) ?? 0n;
      const refunded = (sab?.[k + 2]?.result as bigint | undefined) ?? 0n;
      const m = metaOf.get(token.toLowerCase()) ?? { symbol: "…", name: "", decimals: 18, image: "" };
      base.position = {
        kind: "sablier",
        collection: r.collection,
        assetId: r.assetId,
        token,
        ...m,
        amount: deposited - refunded - r.baseWithdrawn,
        start: Number((sab?.[k + 3]?.result as number | undefined) ?? 0),
        end: Number((sab?.[k + 4]?.result as number | undefined) ?? 0),
        vesting: true,
        earnsEth: false,
        source: `Sablier ${s.version}`,
        href: sablierUrl(s.alias, r.assetId),
        external: true,
      };
      return base;
    });
  }, [raw, list, locks, lockTokens, pools, streams, sab, streamTokens, meta]);

  return { listings, isLoading: isLoading && list.length > 0 };
}

export const sablierUrl = (alias: string, id: bigint | number) =>
  `https://app.sablier.com/vesting/stream/${alias}-${appChain.id}-${id.toString()}`;

/**
 * Reads a Sablier stream reference: a full app link ("…/stream/LK3-8453-1378"), "LK3-8453-1378", or a bare id
 * (assumed v4.0). Returns the collection alias and stream id, or undefined.
 */
export function parseStreamRef(input: string): { alias: string; id: bigint } | undefined {
  const s = input.trim();
  const m = s.match(/(LK\d?)-(\d+)-(\d+)\s*$/i);
  if (m) {
    if (Number(m[2]) !== appChain.id) return undefined;
    return { alias: m[1].toUpperCase(), id: BigInt(m[3]) };
  }
  if (/^\d{1,12}$/.test(s)) return { alias: "LK3", id: BigInt(s) };
  return undefined;
}

/** Seller's 90% of a price. */
export const sellerGets = (price: bigint) => price - (price * FEE_BPS) / 10_000n;
