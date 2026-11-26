import { useState } from "react";
import { useAccount, useWriteContract } from "wagmi";
import { vaultAbi } from "../abis";
import { VAULT } from "../contracts";
import { appChain } from "../chain";
import { compactTokens, eth } from "../lib/format";
import { dateText, progress, timeLeft, vaultHref, type LockView } from "../lib/locks";
import { TxStatus, useTx } from "../lib/tx";
import { Avatar } from "./Avatar";

/** One of the connected wallet's locks in My vault: schedule, dividends and Claim / Withdraw / Extend. */
export function LockRow({ lock }: { lock: LockView }) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [extendDays, setExtendDays] = useState<number | null>(null);
  const mine = address?.toLowerCase() === lock.owner.toLowerCase();

  const remaining = lock.amount - lock.released;
  const p = progress(lock);
  const unlocked = Date.now() / 1000 >= lock.end;
  const extendFrom = Math.max(lock.end, Math.floor(Date.now() / 1000));

  const claim = () =>
    tx.run(() =>
      writeContractAsync({ address: VAULT!, abi: vaultAbi, functionName: "claim", args: [lock.id, address!], chainId: appChain.id }),
    );
  const release = () =>
    tx.run(() =>
      writeContractAsync({ address: VAULT!, abi: vaultAbi, functionName: "release", args: [lock.id, address!], chainId: appChain.id }),
    );
  const extend = (days: number) =>
    tx.run(
      () =>
        writeContractAsync({
          address: VAULT!,
          abi: vaultAbi,
          functionName: "extend",
          args: [lock.id, BigInt(extendFrom + days * 86_400)],
          chainId: appChain.id,
        }),
      () => setExtendDays(null),
    );

  return (
    <article className="vrow">
      <div className="vrow-main">
        <a href={vaultHref(lock.id)} aria-label={`Vault #${lock.id} page`}>
          <Avatar image={lock.image} symbol={lock.symbol} size={56} />
        </a>
        <div>
          <h3>
            <a className="ellipsis vrow-link" href={vaultHref(lock.id)}>
              {lock.name || `$${lock.symbol}`}
            </a>
            <span className={`tag${lock.vesting ? " vest" : ""}`}>{lock.vesting ? "Vest" : "Lock"}</span>
          </h3>
          <span className="hint mono">
            #{lock.id.toString()} · {compactTokens(remaining)} ${lock.symbol}
          </span>
        </div>
        <div className="hide-sm">
          <div className="bar" style={{ marginTop: 0 }}>
            <i style={{ width: `${(p * 100).toFixed(1)}%` }} />
          </div>
          <div className="lc-meta">
            <span>{unlocked ? "Fully unlocked" : timeLeft(lock.end)}</span>
            <span>ends {dateText(lock.end)}</span>
          </div>
        </div>
        <div>
          <span className="hint">ready</span>
          <div className="mono green" style={{ fontWeight: 700 }}>
            {eth(lock.claimable)}
          </div>
          <span className="hint hide-sm">{eth(lock.claimed)} claimed</span>
        </div>
        {mine && (
          <div className="acts">
            <button className="btn btn-claim btn-sm" disabled={tx.busy || lock.claimable === 0n} onClick={claim}>
              Claim
            </button>
            {!lock.vesting && (
              <button className="btn btn-sm" disabled={tx.busy} onClick={() => setExtendDays(extendDays ? null : 30)}>
                Extend
              </button>
            )}
            <button className="btn btn-sm" disabled={tx.busy || lock.releasable === 0n} onClick={release}>
              Withdraw{lock.releasable > 0n ? ` ${compactTokens(lock.releasable)}` : ""}
            </button>
          </div>
        )}
      </div>

      {mine && extendDays !== null && (
        <div className="extend">
          <div className="chips">
            {[30, 60, 90, 180, 365].map((d) => (
              <button key={d} type="button" className={extendDays === d ? "on" : ""} onClick={() => setExtendDays(d)}>
                +{d}d
              </button>
            ))}
          </div>
          <button className="btn btn-primary btn-sm" disabled={tx.busy} onClick={() => extend(extendDays)}>
            Extend to {dateText(extendFrom + extendDays * 86_400)}
          </button>
        </div>
      )}
      {mine && <TxStatus state={tx.state} />}
    </article>
  );
}
