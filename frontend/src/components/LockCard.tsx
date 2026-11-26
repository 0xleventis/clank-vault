import { useState } from "react";
import { useAccount, useWriteContract } from "wagmi";
import { vaultAbi } from "../abis";
import { VAULT } from "../contracts";
import { addressUrl, appChain } from "../chain";
import { compactTokens, eth } from "../lib/format";
import { dateText, progress, timeLeft, type LockView } from "../lib/locks";
import { TxStatus, useTx } from "../lib/tx";
import { Avatar } from "./Avatar";

/** One lock: schedule, dividends and the Claim / Release / Extend actions (for its owner). */
export function LockCard({ lock, readOnly }: { lock: LockView; readOnly?: boolean }) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [extendDays, setExtendDays] = useState<number | null>(null);
  const mine = !readOnly && address?.toLowerCase() === lock.owner.toLowerCase();

  const remaining = lock.amount - lock.released;
  const p = progress(lock);
  const unlocked = Date.now() / 1000 >= lock.end;

  const claim = () =>
    tx.run(() =>
      writeContractAsync({
        address: VAULT!,
        abi: vaultAbi,
        functionName: "claim",
        args: [lock.id, address!],
        chainId: appChain.id,
      }),
    );
  const release = () =>
    tx.run(() =>
      writeContractAsync({
        address: VAULT!,
        abi: vaultAbi,
        functionName: "release",
        args: [lock.id, address!],
        chainId: appChain.id,
      }),
    );
  const extend = (days: number) =>
    tx.run(
      () =>
        writeContractAsync({
          address: VAULT!,
          abi: vaultAbi,
          functionName: "extend",
          args: [lock.id, BigInt(Math.max(lock.end, Math.floor(Date.now() / 1000)) + days * 86_400)],
          chainId: appChain.id,
        }),
      () => setExtendDays(null),
    );

  return (
    <article className="card edge lock-card">
      <div className="spread">
        <a className="token-id" href={addressUrl(lock.token)} target="_blank" rel="noreferrer">
          <Avatar image={lock.image} symbol={lock.symbol} />
          <div className="names">
            <div className="sym ellipsis" style={{ color: "var(--text)" }}>
              ${lock.symbol}
            </div>
            <div className="small muted ellipsis">{lock.name || "Clanker v5 token"}</div>
          </div>
        </a>
        <div className="row" style={{ gap: 6 }}>
          <span className={`pill ${lock.vesting ? "mint" : "gold"}`}>{lock.vesting ? "Vest" : "Lock"}</span>
          <span className="pill mono">#{lock.id.toString()}</span>
        </div>
      </div>

      <div>
        <div className="spread small">
          <span className="muted">{unlocked ? "Fully unlocked" : timeLeft(lock.end)}</span>
          <span className="dim">
            {dateText(lock.start)} → {dateText(lock.end)}
          </span>
        </div>
        <div className="progress mt" style={{ marginTop: 8 }}>
          <span style={{ width: `${(p * 100).toFixed(1)}%` }} />
        </div>
      </div>

      <div className="mini-stats">
        <div>
          <span className="label">In vault</span>
          <span className="v">{compactTokens(remaining)}</span>
        </div>
        <div>
          <span className="label">Unlockable</span>
          <span className="v">{compactTokens(lock.releasable)}</span>
        </div>
        <div>
          <span className="label">Claimed</span>
          <span className="v">{eth(lock.claimed)}</span>
        </div>
      </div>

      <div className="earn">
        <div>
          <div className="label" style={{ color: "var(--mint)", opacity: 0.75 }}>
            Dividends ready
          </div>
          <div className="amt">{eth(lock.claimable)}</div>
        </div>
        {mine && (
          <button className="btn btn-claim" disabled={tx.busy || lock.claimable === 0n} onClick={claim}>
            Claim
          </button>
        )}
      </div>

      {mine && (
        <>
          <div className="row">
            <button className="btn btn-sm" disabled={tx.busy || lock.releasable === 0n} onClick={release}>
              Withdraw {lock.releasable > 0n ? compactTokens(lock.releasable) : "tokens"}
            </button>
            {!lock.vesting && (
              <button className="btn btn-sm btn-ghost" disabled={tx.busy} onClick={() => setExtendDays(extendDays ? null : 30)}>
                Extend lock
              </button>
            )}
          </div>
          {extendDays !== null && (
            <div className="subpanel">
              <div className="spread">
                <span className="small muted">Add to the lock</span>
                <div className="chips">
                  {[30, 60, 90, 180, 365].map((d) => (
                    <button key={d} className={`chip${extendDays === d ? " on" : ""}`} onClick={() => setExtendDays(d)}>
                      +{d}d
                    </button>
                  ))}
                </div>
              </div>
              <button className="btn btn-primary btn-sm" disabled={tx.busy} onClick={() => extend(extendDays)}>
                Extend to {dateText(Math.max(lock.end, Math.floor(Date.now() / 1000)) + extendDays * 86_400)}
              </button>
            </div>
          )}
          <TxStatus state={tx.state} />
        </>
      )}
    </article>
  );
}
