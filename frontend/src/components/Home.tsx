import { useMemo } from "react";
import { DEPLOYED } from "../contracts";
import { eth } from "../lib/format";
import { useLocks, useRecentLockIds } from "../lib/locks";
import { LockCard } from "./LockCard";
import { VaultDial } from "./VaultDial";

export function Home() {
  const { ids, count } = useRecentLockIds(9);
  const { locks } = useLocks(ids);
  const totals = useMemo(() => {
    let claimed = 0n;
    let ready = 0n;
    const tokens = new Set<string>();
    for (const l of locks) {
      claimed += l.claimed;
      ready += l.claimable;
      tokens.add(l.token);
    }
    return { claimed, ready, tokens: tokens.size };
  }, [locks]);

  return (
    <div className="page">
      <section className="hero">
        <div>
          <div className="eyebrow">Built on Clanker v5 · Base</div>
          <h1>
            Lock your supply.
            <br />
            <em className="gold">Keep the dividends.</em>
          </h1>
          <p className="lead">
            Every other locker quietly keeps the holder rewards your locked tokens earn. Clank Vault passes them back
            to you. Lock or vest your supply and claim your share of every trade's dividends, in ETH, with one click.
          </p>
          <div className="hero-cta">
            <a className="btn btn-primary btn-lg" href="#/launch">
              Launch a token
            </a>
            <a className="btn btn-lg" href="#/lock">
              Lock existing tokens
            </a>
          </div>
        </div>
        <VaultDial />
      </section>

      <section className="stats">
        <div className="stat">
          <div className="value">{count === undefined ? "—" : count.toString()}</div>
          <div className="label">Locks created</div>
        </div>
        <div className="stat">
          <div className="value">{DEPLOYED ? eth(totals.claimed + totals.ready) : "—"}</div>
          <div className="label">Dividends earned by recent locks</div>
        </div>
        <div className="stat">
          <div className="value">0%</div>
          <div className="label">Vault fee: dividends are yours</div>
        </div>
      </section>

      <section className="mt-lg">
        <div className="section-head">
          <div>
            <div className="eyebrow">The difference</div>
            <h2>Locked doesn't mean idle.</h2>
          </div>
        </div>
        <div className="compare">
          <div className="card">
            <h3 className="muted">A typical token locker</h3>
            <ul className="ticks">
              <li>Tokens sit in a contract that is the holder on paper</li>
              <li>Holder dividends on that supply build up where nobody can claim them</li>
              <li>The longer you lock, the more you give up</li>
            </ul>
          </div>
          <div className="card edge">
            <h3>
              <span className="gold">Clank Vault</span>
            </h3>
            <ul className="ticks yes">
              <li>The vault claims its own Clanker dividends and credits every locker pro-rata</li>
              <li>Claim at any time while your tokens stay locked</li>
              <li>Locks and linear vests, no admin keys, no fee, no early exits</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="mt-lg">
        <div className="section-head">
          <div>
            <div className="eyebrow">How it works</div>
            <h2>Three steps. No trade-offs.</h2>
          </div>
          <a className="btn btn-sm" href="#/how">
            Read the details
          </a>
        </div>
        <div className="steps">
          <div className="card">
            <div className="step-n">i.</div>
            <h3>Launch or bring a token</h3>
            <p className="muted small">
              Launch on Clanker v5 from here with a first buy, or lock any Clanker v5 token you already hold.
            </p>
          </div>
          <div className="card">
            <div className="step-n">ii.</div>
            <h3>Lock or vest for 1–3 months</h3>
            <p className="muted small">
              Pick how much of your supply and for how long. Cliff lock or linear vest, enforced by the contract.
            </p>
          </div>
          <div className="card">
            <div className="step-n">iii.</div>
            <h3>Claim your dividends</h3>
            <p className="muted small">
              Every trade's holder tax builds up for the vault. Your share of it is ready to claim in ETH whenever
              you like.
            </p>
          </div>
        </div>
      </section>

      <section className="mt-lg">
        <div className="section-head">
          <div>
            <div className="eyebrow">Live</div>
            <h2>Latest locks</h2>
          </div>
        </div>
        {!DEPLOYED ? (
          <div className="card empty">
            <h3>Opening soon</h3>
            <p>The vault contracts aren't deployed on Base yet. Every page is ready to explore.</p>
          </div>
        ) : locks.length === 0 ? (
          <div className="card empty">
            <h3>No locks yet</h3>
            <p>Be the first: launch a token and lock part of your supply.</p>
          </div>
        ) : (
          <div className="lock-grid">
            {locks.map((l) => (
              <LockCard key={l.id.toString()} lock={l} readOnly />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
