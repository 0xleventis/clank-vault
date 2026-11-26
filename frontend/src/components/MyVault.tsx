import { useMemo } from "react";
import { useAccount, useWriteContract } from "wagmi";
import { vaultAbi } from "../abis";
import { VAULT } from "../contracts";
import { appChain } from "../chain";
import { eth } from "../lib/format";
import { useLocks, useOwnedLockIds } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { LockCard } from "./LockCard";
import { NotLiveBanner } from "./NotDeployed";

export function MyVault() {
  const { address, isConnected } = useAccount();
  const ids = useOwnedLockIds(address);
  const { locks, isLoading } = useLocks(ids);
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();

  const t = useMemo(() => {
    let ready = 0n;
    let claimed = 0n;
    const claimIds: bigint[] = [];
    for (const l of locks) {
      ready += l.claimable;
      claimed += l.claimed;
      if (l.claimable > 0n) claimIds.push(l.id);
    }
    return { ready, claimed, claimIds };
  }, [locks]);

  const claimAll = () =>
    tx.run(() =>
      writeContractAsync({
        address: VAULT!,
        abi: vaultAbi,
        functionName: "claimMany",
        args: [t.claimIds, address!],
        chainId: appChain.id,
      }),
    );

  return (
    <div className="page">
      {!VAULT && <NotLiveBanner />}
      <div className="eyebrow">Your vault</div>

      <div className="card edge portfolio">
        <div>
          <div className="label" style={{ color: "var(--mint)", opacity: 0.8 }}>
            Dividends ready to claim
          </div>
          <div className="big">{eth(t.ready)}</div>
          <div className="muted small mt" style={{ marginTop: 10 }}>
            {locks.length} {locks.length === 1 ? "lock" : "locks"} · {eth(t.claimed)} claimed so far
          </div>
        </div>
        <div className="grid" style={{ justifyItems: "end" }}>
          <WalletGate>
            <button className="btn btn-claim btn-lg" disabled={tx.busy || t.claimIds.length === 0} onClick={claimAll}>
              {t.claimIds.length > 1 ? `Claim all (${t.claimIds.length})` : "Claim"}
            </button>
          </WalletGate>
          <TxStatus state={tx.state} />
        </div>
      </div>

      <div className="section-head mt-lg" style={{ marginTop: 48 }}>
        <h2>Locks &amp; vests</h2>
        <div className="row">
          <a className="btn btn-sm" href="#/lock">
            Lock tokens
          </a>
          <a className="btn btn-sm btn-primary" href="#/launch">
            Launch
          </a>
        </div>
      </div>

      {!isConnected ? (
        <div className="card empty">
          <h3>Connect to open your vault</h3>
          <p>Your locks, vests and claimable dividends show up here.</p>
        </div>
      ) : isLoading ? (
        <div className="card empty">
          <p>Opening your vault…</p>
        </div>
      ) : locks.length === 0 ? (
        <div className="card empty">
          <h3>Nothing locked yet</h3>
          <p>Launch a token with a lock, or lock Clanker v5 tokens you already hold.</p>
        </div>
      ) : (
        <div className="lock-grid">
          {locks.map((l) => (
            <LockCard key={l.id.toString()} lock={l} />
          ))}
        </div>
      )}
    </div>
  );
}
