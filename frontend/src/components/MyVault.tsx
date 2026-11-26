import { useMemo } from "react";
import { useAccount, useWriteContract } from "wagmi";
import { vaultAbi } from "../abis";
import { VAULT } from "../contracts";
import { appChain } from "../chain";
import { eth } from "../lib/format";
import { dateText, earned, useLocks, useOwnedLockIds, type LockView } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { LockRow } from "./LockRow";
import { NotLiveBanner } from "./NotDeployed";

export function MyVault() {
  const { address, isConnected } = useAccount();
  const ids = useOwnedLockIds(address);
  const { locks, isLoading } = useLocks(ids);
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();

  const t = useMemo(() => {
    const now = Date.now() / 1000;
    let ready = 0n;
    let claimed = 0n;
    const claimIds: bigint[] = [];
    let next: LockView | undefined;
    let best: LockView | undefined;
    for (const l of locks) {
      ready += l.claimable;
      claimed += l.claimed;
      if (l.claimable > 0n) claimIds.push(l.id);
      if (l.end > now && (!next || l.end < next.end)) next = l;
      if (!best || earned(l) > earned(best)) best = l;
    }
    return { ready, claimed, claimIds, next, best: best && earned(best) > 0n ? best : undefined };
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

  const daysTo = (end: number) => Math.max(0, Math.ceil((end - Date.now() / 1000) / 86_400));

  return (
    <div className="page">
      {!VAULT && <NotLiveBanner />}
      <div className="page-h">
        <h1>My vault</h1>
      </div>

      <div className="vault-top">
        <div className="claimable">
          <span className="hint" style={{ fontWeight: 600 }}>
            Ready to claim
          </span>
          <div className="big">
            {eth(t.ready).replace(/ ETH$/, "")}
            <small>ETH</small>
          </div>
          <WalletGate>
            <button className="btn btn-claim btn-lg" disabled={tx.busy || t.claimIds.length === 0} onClick={claimAll}>
              {t.claimIds.length > 1 ? `Claim all (${t.claimIds.length})` : "Claim"}
            </button>
          </WalletGate>
          <TxStatus state={tx.state} />
        </div>
        <div className="vstats">
          <div>
            <span>Claimed so far</span>
            <b>{eth(t.claimed)}</b>
          </div>
          <div>
            <span>Locks</span>
            <b>{locks.length}</b>
          </div>
          <div>
            <span>Next unlock</span>
            <b>{t.next ? `${daysTo(t.next.end)}d` : "—"}</b>
            {t.next && (
              <span>
                ${t.next.symbol}, {dateText(t.next.end)}
              </span>
            )}
          </div>
          <div>
            <span>Best earner</span>
            <b className="green ellipsis">{t.best ? `$${t.best.symbol}` : "—"}</b>
            {t.best && <span>{eth(earned(t.best))} earned</span>}
          </div>
        </div>
      </div>

      <div className="sec-title">
        <h2>Locks and vests</h2>
        <div className="row">
          <a className="btn btn-sm" href="#/lock">
            Lock a coin
          </a>
          <a className="btn btn-sm btn-primary" href="#/launch">
            Launch
          </a>
        </div>
      </div>

      {!isConnected ? (
        <div className="empty">
          <h3>Connect to open your vault</h3>
          <p>Your locks, vests and claimable ETH show up here.</p>
        </div>
      ) : isLoading ? (
        <div className="empty">
          <p>Opening your vault…</p>
        </div>
      ) : locks.length === 0 ? (
        <div className="empty">
          <h3>Nothing locked yet</h3>
          <p>Launch a coin with a lock, or lock Clanker v5 coins you already hold.</p>
        </div>
      ) : (
        <div className="vlist">
          {locks.map((l) => (
            <LockRow key={l.id.toString()} lock={l} />
          ))}
        </div>
      )}
    </div>
  );
}
