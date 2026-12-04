import { useMemo, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { useReadContracts } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { tokenAbi } from "../extAbis";
import { addressUrl, appChain, chainKey, chainName, clankerUrl, explorerName } from "../chain";
import { compactTokens, shortAddress } from "../lib/format";
import { ago, vaultHref } from "../lib/locks";
import { Avatar } from "./Avatar";

/** One row of GET /api/launches (see api/launches.ts). */
type Launch = {
  token: string;
  creator: string;
  bought: string;
  locked: string;
  lockId: string | null;
  block: number;
  tx: string;
  time: number;
};
type Feed = { launches: Launch[]; complete: boolean; error?: string };

const FIRST = 12;

/** Every coin launched through Clank Vault's launcher, newest first. */
export function LaunchFeed() {
  const [showAll, setShowAll] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: ["launches", appChain.id],
    queryFn: async (): Promise<Feed> => {
      const res = await fetch(`/api/launches?chain=${chainKey ?? "base"}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const launches = useMemo(
    () =>
      (data?.launches ?? []).filter(
        (l) => isAddress(l.token, { strict: false }) && isAddress(l.creator, { strict: false }) && /^\d+$/.test(l.bought) && /^\d+$/.test(l.locked),
      ),
    [data],
  );
  const shown = showAll ? launches : launches.slice(0, FIRST);
  const tokens = useMemo(() => shown.map((l) => getAddress(l.token)), [shown]);

  const { data: meta } = useReadContracts({
    allowFailure: true,
    contracts: tokens.flatMap((t) => [
      { address: t, abi: tokenAbi, functionName: "symbol", chainId: appChain.id } as const,
      { address: t, abi: tokenAbi, functionName: "name", chainId: appChain.id } as const,
      { address: t, abi: tokenAbi, functionName: "extraMetadata", args: ["image"], chainId: appChain.id } as const,
    ]),
    query: { enabled: tokens.length > 0, staleTime: 300_000 },
  });

  return (
    <>
      <div className="sec">
        <h2>
          Launched <span className="hl">here</span>
        </h2>
        {launches.length > 0 && (
          <span className="hint">
            {launches.length} coin{launches.length === 1 ? "" : "s"} launched through Clank Vault
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="empty">
          <p>Loading launches…</p>
        </div>
      ) : isError || (data?.error && launches.length === 0) ? (
        <div className="empty">
          <p>Couldn't load the launch list just now. It refreshes every minute.</p>
        </div>
      ) : launches.length === 0 ? (
        <div className="empty">
          <h3>{data?.complete === false ? "Catching up…" : "No launches yet"}</h3>
          <p>
            {data?.complete === false
              ? `Still reading past launches from ${chainName}. Check back in a minute.`
              : "Be the first to launch a coin through Clank Vault."}
          </p>
          <a className="btn btn-primary" href="#/launch">
            Launch a coin
          </a>
        </div>
      ) : (
        <>
          <div className="feed">
            {shown.map((l, i) => {
              const r = (k: number) => meta?.[i * 3 + k]?.result as string | undefined;
              return <LaunchCard key={`${l.tx}-${l.token}`} l={l} symbol={r(0)} name={r(1)} image={r(2)} />;
            })}
          </div>
          {launches.length > FIRST && (
            <button type="button" className="btn sk-more" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? "Show fewer" : `Show all ${launches.length} launches`}
            </button>
          )}
        </>
      )}
    </>
  );
}

function LaunchCard({ l, symbol, name, image }: { l: Launch; symbol?: string; name?: string; image?: string }) {
  const sym = symbol ?? "…";
  const bought = BigInt(l.bought);
  const locked = BigInt(l.locked);
  const pct = bought > 0n ? Number((locked * 1000n) / bought) / 10 : 0;
  const clanker = clankerUrl(l.token);
  const href = clanker ?? addressUrl(l.token as Address);
  const where = clanker ? "Clanker" : explorerName;
  return (
    <div className="lc lc-link">
      <Avatar image={image} symbol={sym} size={70} />
      <div>
        <div className="lc-top">
          <div>
            <h3 className="ellipsis">
              <a className="lc-main" href={href} target="_blank" rel="noreferrer" aria-label={`${name || `$${sym}`} on ${where}`}>
                {name || `$${sym}`}
              </a>
            </h3>
            <span className="tk ellipsis">
              ${sym} · {shortAddress(l.token)}
            </span>
          </div>
          {l.lockId !== null ? (
            <a className="tag vest lc-lock" href={vaultHref(BigInt(l.lockId))} title="Open this lock in Clank Vault">
              Lock #{l.lockId} →
            </a>
          ) : (
            <span className="tag">No lock</span>
          )}
        </div>
        <div className="lc-meta">
          <span>by {shortAddress(l.creator)}</span>
          <span>{ago(l.time)}</span>
        </div>
        <div className="lc-money">
          <span>
            <span className="lbl">locked </span>
            <span className="paid">{locked > 0n ? `${pct}% of buy` : "none"}</span>
          </span>
          <span className="lbl">{locked > 0n ? `${compactTokens(locked)} $${sym}` : bought > 0n ? "first buy, no lock" : "no first buy"}</span>
        </div>
      </div>
    </div>
  );
}
