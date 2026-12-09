import { useMemo } from "react";
import { parseEventLogs, type Address, type TransactionReceipt } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { bankrVaultAbi } from "../abis";
import { tokenAbi } from "../extAbis";
import { BANKR_VAULT, BNKR } from "../contracts";
import { WETH, appChain } from "../chain";

/** Matches BankrVault.Kind. */
export const KIND = { None: 0, Hook: 1, Doppler: 2 } as const;

export type Reward = { asset: Address; amount: bigint };

export type BankrLockView = {
  id: bigint;
  owner: Address;
  token: Address;
  start: number;
  end: number;
  vesting: boolean;
  amount: bigint;
  released: bigint;
  releasable: bigint;
  /** Claimable now, per asset (WETH = paid as ETH). */
  rewards: Reward[];
  /** ETH part of `rewards`. */
  claimable: bigint;
  /** 1 = Bankr Hook coin (earns), 2 = bankrbot Doppler coin (doesn't). */
  kind: number;
  /** Earns its rewards in ETH (WETH-quoted Hook coin). */
  native: boolean;
  symbol: string;
  name: string;
  decimals: number;
};

type RawLock = { owner: Address; token: Address; start: bigint; end: bigint; vesting: boolean; amount: bigint; released: bigint };

/** Full Bankr lock state for `ids`, refreshed every 20 s. */
export function useBankrLocks(ids: readonly bigint[] | undefined) {
  const list = ids ?? [];
  const { data: raw, isLoading } = useReadContracts({
    allowFailure: false,
    contracts: list.flatMap((id) => [
      { address: BANKR_VAULT!, abi: bankrVaultAbi, functionName: "getLock", args: [id], chainId: appChain.id } as const,
      { address: BANKR_VAULT!, abi: bankrVaultAbi, functionName: "claimableAll", args: [id], chainId: appChain.id } as const,
      { address: BANKR_VAULT!, abi: bankrVaultAbi, functionName: "releasable", args: [id], chainId: appChain.id } as const,
    ]),
    query: { enabled: !!BANKR_VAULT && list.length > 0, refetchInterval: 20_000 },
  });

  const tokens = useMemo(() => {
    if (!raw) return [] as Address[];
    const set = new Set<Address>();
    for (let i = 0; i < list.length; i++) set.add((raw[i * 3] as RawLock).token);
    return [...set];
  }, [raw, list.length]);

  const { data: info } = useReadContracts({
    allowFailure: true,
    contracts: tokens.flatMap((t) => [
      { address: t, abi: tokenAbi, functionName: "symbol", chainId: appChain.id } as const,
      { address: t, abi: tokenAbi, functionName: "name", chainId: appChain.id } as const,
      { address: t, abi: tokenAbi, functionName: "decimals", chainId: appChain.id } as const,
      { address: BANKR_VAULT!, abi: bankrVaultAbi, functionName: "poolOf", args: [t], chainId: appChain.id } as const,
    ]),
    query: { enabled: !!BANKR_VAULT && tokens.length > 0, staleTime: 300_000 },
  });

  const locks = useMemo<BankrLockView[]>(() => {
    if (!raw) return [];
    const meta = new Map<string, { symbol: string; name: string; decimals: number; kind: number; native: boolean }>();
    tokens.forEach((t, i) => {
      const pool = info?.[i * 4 + 3]?.result as readonly [number, Address, Address, boolean, bigint] | undefined;
      meta.set(t.toLowerCase(), {
        symbol: (info?.[i * 4]?.result as string | undefined) ?? "…",
        name: (info?.[i * 4 + 1]?.result as string | undefined) ?? "",
        decimals: Number((info?.[i * 4 + 2]?.result as number | undefined) ?? 18),
        kind: Number(pool?.[0] ?? 0),
        native: !!pool?.[3],
      });
    });
    return list.map((id, i) => {
      const l = raw[i * 3] as RawLock;
      const [assets, amounts] = raw[i * 3 + 1] as readonly [readonly Address[], readonly bigint[]];
      const rewards = assets.map((asset, k) => ({ asset, amount: amounts[k] })).filter((r) => r.amount > 0n);
      const m = meta.get(l.token.toLowerCase()) ?? { symbol: "…", name: "", decimals: 18, kind: 0, native: false };
      return {
        id,
        owner: l.owner,
        token: l.token,
        start: Number(l.start),
        end: Number(l.end),
        vesting: l.vesting,
        amount: l.amount,
        released: l.released,
        releasable: raw[i * 3 + 2] as bigint,
        rewards,
        claimable: rewards.find((r) => r.asset.toLowerCase() === WETH)?.amount ?? 0n,
        ...m,
      };
    });
  }, [raw, info, tokens, list]);

  return { locks, isLoading: isLoading && list.length > 0 };
}

/** Bankr lock ids owned by `owner` (first 200), newest first. */
export function useOwnedBankrLockIds(owner: Address | undefined) {
  const { data } = useReadContract({
    address: BANKR_VAULT,
    abi: bankrVaultAbi,
    functionName: "locksOf",
    args: owner ? [owner, 0n, 200n] : undefined,
    chainId: appChain.id,
    query: { enabled: !!BANKR_VAULT && !!owner, refetchInterval: 30_000 },
  });
  return useMemo(() => (data ? [...data].reverse() : undefined), [data]);
}

/** Total Bankr locks so far. */
export function useBankrLockCount() {
  const { data } = useReadContract({
    address: BANKR_VAULT,
    abi: bankrVaultAbi,
    functionName: "lockCount",
    chainId: appChain.id,
    query: { enabled: !!BANKR_VAULT, refetchInterval: 30_000 },
  });
  return data;
}

/** Labels for reward assets: ETH, BNKR, the coin's own symbol, else the token's symbol. */
export function useAssetSymbols(assets: readonly Address[]) {
  const others = useMemo(
    () => [...new Set(assets.map((a) => a.toLowerCase()))].filter((a) => a !== WETH && a !== BNKR.toLowerCase()) as Address[],
    [assets],
  );
  const { data } = useReadContracts({
    allowFailure: true,
    contracts: others.flatMap((a) => [
      { address: a, abi: tokenAbi, functionName: "symbol", chainId: appChain.id } as const,
      { address: a, abi: tokenAbi, functionName: "decimals", chainId: appChain.id } as const,
    ]),
    query: { enabled: others.length > 0, staleTime: 3_600_000 },
  });
  return useMemo(() => {
    const m = new Map<string, { symbol: string; decimals: number }>();
    m.set(WETH, { symbol: "ETH", decimals: 18 });
    m.set(BNKR.toLowerCase(), { symbol: "BNKR", decimals: 18 });
    others.forEach((a, i) =>
      m.set(a, {
        symbol: (data?.[i * 2]?.result as string | undefined) ?? "…",
        decimals: Number((data?.[i * 2 + 1]?.result as number | undefined) ?? 18),
      }),
    );
    return m;
  }, [others, data]);
}

/** In-app route for one Bankr lock. */
export const bankrHref = (id: bigint | number) => `#/b/${id.toString()}`;

/** Bankr lock ids created by a transaction. */
export function bankrLockIdsFromReceipt(receipt: TransactionReceipt): bigint[] {
  if (!BANKR_VAULT) return [];
  return parseEventLogs({ abi: bankrVaultAbi, eventName: "Locked", logs: receipt.logs })
    .filter((log) => log.address.toLowerCase() === BANKR_VAULT!.toLowerCase())
    .map((log) => log.args.id);
}
