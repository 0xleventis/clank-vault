import { useMemo } from "react";
import { parseEventLogs, type Address, type TransactionReceipt } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { vaultAbi } from "../abis";
import { tokenAbi } from "../extAbis";
import { VAULT } from "../contracts";
import { appChain, chainQuery } from "../chain";

export type LockView = {
  id: bigint;
  owner: Address;
  token: Address;
  start: number;
  end: number;
  vesting: boolean;
  amount: bigint;
  released: bigint;
  claimed: bigint;
  claimable: bigint;
  releasable: bigint;
  symbol: string;
  name: string;
  image: string;
};

/** Full lock state (schedule, dividends, token info) for `ids`, refreshed every 20 s. */
export function useLocks(ids: readonly bigint[] | undefined) {
  const list = ids ?? [];
  const { data: raw, isLoading } = useReadContracts({
    allowFailure: false,
    contracts: list.flatMap((id) => [
      { address: VAULT!, abi: vaultAbi, functionName: "getLock", args: [id], chainId: appChain.id } as const,
      { address: VAULT!, abi: vaultAbi, functionName: "claimable", args: [id], chainId: appChain.id } as const,
      { address: VAULT!, abi: vaultAbi, functionName: "releasable", args: [id], chainId: appChain.id } as const,
    ]),
    query: { enabled: !!VAULT && list.length > 0, refetchInterval: 20_000 },
  });

  const tokens = useMemo(() => {
    if (!raw) return [] as Address[];
    const set = new Set<Address>();
    for (let i = 0; i < list.length; i++) set.add((raw[i * 3] as { token: Address }).token);
    return [...set];
  }, [raw, list.length]);

  const { data: info } = useReadContracts({
    allowFailure: true,
    contracts: tokens.flatMap((t) => [
      { address: t, abi: tokenAbi, functionName: "symbol", chainId: appChain.id } as const,
      { address: t, abi: tokenAbi, functionName: "name", chainId: appChain.id } as const,
      { address: t, abi: tokenAbi, functionName: "extraMetadata", args: ["image"], chainId: appChain.id } as const,
    ]),
    query: { enabled: tokens.length > 0, staleTime: 300_000 },
  });

  const locks = useMemo<LockView[]>(() => {
    if (!raw) return [];
    const meta = new Map<Address, { symbol: string; name: string; image: string }>();
    tokens.forEach((t, i) => {
      const s = info?.[i * 3]?.result as string | undefined;
      const n = info?.[i * 3 + 1]?.result as string | undefined;
      const img = info?.[i * 3 + 2]?.result as string | undefined;
      meta.set(t, { symbol: s ?? "…", name: n ?? "", image: img ?? "" });
    });
    return list.map((id, i) => {
      const l = raw[i * 3] as {
        owner: Address;
        token: Address;
        start: bigint;
        end: bigint;
        vesting: boolean;
        amount: bigint;
        released: bigint;
        claimed: bigint;
      };
      const m = meta.get(l.token) ?? { symbol: "…", name: "", image: "" };
      return {
        id,
        owner: l.owner,
        token: l.token,
        start: Number(l.start),
        end: Number(l.end),
        vesting: l.vesting,
        amount: l.amount,
        released: l.released,
        claimed: l.claimed,
        claimable: raw[i * 3 + 1] as bigint,
        releasable: raw[i * 3 + 2] as bigint,
        ...m,
      };
    });
  }, [raw, info, tokens, list]);

  return { locks, isLoading: isLoading && list.length > 0 };
}

/** The newest `n` lock ids, newest first. */
export function useRecentLockIds(n: number) {
  const { data: count } = useReadContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "lockCount",
    chainId: appChain.id,
    query: { enabled: !!VAULT, refetchInterval: 30_000 },
  });
  const ids = useMemo(() => {
    if (count === undefined) return undefined;
    const out: bigint[] = [];
    for (let i = count - 1n; i >= 0n && out.length < n; i--) out.push(i);
    return out;
  }, [count, n]);
  return { ids, count };
}

/** Lock ids owned by `owner` (first 200). */
export function useOwnedLockIds(owner: Address | undefined) {
  const { data } = useReadContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "locksOf",
    args: owner ? [owner, 0n, 200n] : undefined,
    chainId: appChain.id,
    query: { enabled: !!VAULT && !!owner, refetchInterval: 30_000 },
  });
  return useMemo(() => (data ? [...data].reverse() : undefined), [data]);
}

/** 0..1 share of the schedule elapsed. */
export function progress(l: Pick<LockView, "start" | "end">, now = Date.now() / 1000) {
  if (now >= l.end) return 1;
  return Math.max(0, (now - l.start) / (l.end - l.start));
}

export function timeLeft(end: number, now = Date.now() / 1000) {
  const s = end - now;
  if (s <= 0) return "Unlocked";
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  if (d > 0) return `${d}d ${h}h left`;
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m left`;
}

export const dateText = (ts: number) =>
  new Date(ts * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Only http(s) and data:image URLs are rendered as images. */
export function safeImage(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const u = url.trim();
  if (u.startsWith("ipfs://")) return `https://ipfs.io/ipfs/${u.slice(7)}`;
  if (/^https:\/\//i.test(u) || /^data:image\/(png|jpe?g|gif|webp);/i.test(u)) return u;
  return undefined;
}

/** "3m ago", "5h ago", "2d ago". */
export function ago(ts: number, now = Date.now() / 1000) {
  const s = Math.max(0, now - ts);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** ETH a lock has earned so far: claimed plus ready to claim. */
export const earned = (l: Pick<LockView, "claimed" | "claimable">) => l.claimed + l.claimable;

/** How many of the newest locks the feed and ticker show. */
export const FEED_SIZE = 24;

/** The newest locks, shared by the feed and the ticker (wagmi dedupes the reads). */
export function useFeedLocks() {
  const { ids, count } = useRecentLockIds(FEED_SIZE);
  const { locks, isLoading } = useLocks(ids);
  return { locks, count, isLoading: isLoading || (!!VAULT && ids === undefined) };
}

/** In-app route for one lock, e.g. "#/v/12". */
export const vaultHref = (id: bigint | number) => `#/v/${id.toString()}`;

/** Full shareable URL for one lock. */
export const vaultUrl = (id: bigint | number) =>
  `${window.location.origin}${window.location.pathname}${chainQuery}${vaultHref(id)}`;

/** Lock ids created by a transaction: the vault's Locked events in its receipt. */
export function lockIdsFromReceipt(receipt: TransactionReceipt): bigint[] {
  if (!VAULT) return [];
  return parseEventLogs({ abi: vaultAbi, eventName: "Locked", logs: receipt.logs })
    .filter((log) => log.address.toLowerCase() === VAULT!.toLowerCase())
    .map((log) => log.args.id);
}
