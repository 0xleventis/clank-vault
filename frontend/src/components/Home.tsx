import { useMemo, useState } from "react";
import { addressUrl } from "../chain";
import { DEPLOYED } from "../contracts";
import { compactTokens, eth, shortAddress } from "../lib/format";
import { FEED_SIZE, ago, earned, progress, timeLeft, useFeedLocks, type LockView } from "../lib/locks";
import { Avatar } from "./Avatar";
import { FeedCard, type FeedCardProps } from "./FeedCard";
import { TokenAddress } from "./TokenAddress";

type Sort = "new" | "earned" | "ready" | "soon";
const SORTS: { key: Sort; label: string }[] = [
  { key: "new", label: "New" },
  { key: "earned", label: "Top earners" },
  { key: "ready", label: "Most to claim" },
  { key: "soon", label: "Unlocking soon" },
];
const cmp = (a: bigint, b: bigint) => (a > b ? -1 : a < b ? 1 : 0);
const SORTERS: Record<Sort, (a: LockView, b: LockView) => number> = {
  new: (a, b) => cmp(a.id, b.id),
  earned: (a, b) => cmp(earned(a), earned(b)),
  ready: (a, b) => cmp(a.claimable, b.claimable),
  soon: (a, b) => {
    const now = Date.now() / 1000;
    const la = a.end <= now ? Infinity : a.end;
    const lb = b.end <= now ? Infinity : b.end;
    return la - lb;
  },
};

/** Shown only before the contracts are deployed, so the feed isn't a blank page. Clearly labelled as examples. */
const EXAMPLES: FeedCardProps[] = [
  { symbol: "TIDE", name: "Tidepool", vesting: false, sub: "$TIDE · 95M locked", progress: 0.33, meta: ["40d left"], earned: "0.507 ETH", ready: "0.048 ETH", example: true },
  { symbol: "FORGE", name: "Forge Protocol", vesting: true, sub: "$FORGE · 180M locked", progress: 0.64, meta: ["21d left"], earned: "1.284 ETH", ready: "0.112 ETH", example: true },
  { symbol: "OKRA", name: "Okra Club", vesting: false, sub: "$OKRA · 250M locked", progress: 0.88, meta: ["7d left"], earned: "2.031 ETH", ready: "0.219 ETH", example: true },
];

function toCard(l: LockView): FeedCardProps {
  const now = Date.now() / 1000;
  return {
    symbol: l.symbol,
    name: l.name,
    image: l.image,
    vesting: l.vesting,
    sub: `$${l.symbol} · ${compactTokens(l.amount - l.released)} locked`,
    progress: progress(l),
    meta: [l.end <= now ? "Unlocked" : timeLeft(l.end).replace(/ \d+h left$/, " left"), `by ${shortAddress(l.owner)}`, ago(l.start)],
    earned: eth(earned(l)),
    ready: eth(l.claimable),
    href: addressUrl(l.token),
  };
}

export function Home() {
  const { locks, count, isLoading } = useFeedLocks();
  const [sort, setSort] = useState<Sort>("new");
  const [query, setQuery] = useState("");

  const total = useMemo(() => locks.reduce((s, l) => s + earned(l), 0n), [locks]);
  const top = useMemo(() => {
    const best = locks.reduce<LockView | undefined>((b, l) => (!b || earned(l) > earned(b) ? l : b), undefined);
    return best && earned(best) > 0n ? best : undefined;
  }, [locks]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\$/, "");
    return locks
      .filter((l) => !q || l.symbol.toLowerCase().includes(q) || l.name.toLowerCase().includes(q))
      .sort(SORTERS[sort]);
  }, [locks, sort, query]);

  return (
    <div className="page">
      <div className="pitch">
        <div>
          <h1>
            Lock your bags.
            <br />
            <em>Keep the dividends.</em>
          </h1>
          <p>
            Clanker v5 coins pay holders on every trade. Other lockers keep that money stuck. Clank Vault pays it out
            to whoever locked, in ETH, any time.
          </p>
        </div>
        <div className="row">
          <a className="btn btn-primary btn-lg" href="#/launch">
            Launch a coin
          </a>
          <a className="btn btn-lg" href="#/lock">
            Lock a coin
          </a>
        </div>
      </div>

      <TokenAddress />

      <div className="statline">
        {DEPLOYED ? (
          <span className="live">
            <span className="pulse" />
            Live
          </span>
        ) : (
          <span className="live off">
            <span className="pulse" />
            Opening soon
          </span>
        )}
        <span>
          <b>{count === undefined ? "—" : count.toLocaleString()}</b>locks
        </span>
        <span>
          <b className="green">{DEPLOYED ? eth(total) : "—"}</b>earned by the latest {FEED_SIZE}
        </span>
        <span>
          <b>0%</b>vault fee
        </span>
        <span>
          <b>0</b>admin keys
        </span>
      </div>

      {top && (
        <a className="king" href={addressUrl(top.token)} target="_blank" rel="noreferrer">
          <Avatar image={top.image} symbol={top.symbol} size={64} />
          <div>
            <span className="crown">Top earner in the feed</span>
            <h3 className="ellipsis">
              {top.name || `$${top.symbol}`}{" "}
              <span className="muted mono" style={{ fontSize: 14 }}>
                ${top.symbol}
              </span>
            </h3>
          </div>
          <div className="nums">
            <div>
              <span>Earned by lockers</span>
              <b className="green">{eth(earned(top))}</b>
            </div>
            <div>
              <span>Locked</span>
              <b>{compactTokens(top.amount - top.released)}</b>
            </div>
            <div>
              <span>Unlocks</span>
              <b>{timeLeft(top.end).replace(/ left$/, "")}</b>
            </div>
          </div>
        </a>
      )}

      {DEPLOYED && (
        <div className="feed-bar">
          <div className="filters" role="group" aria-label="Sort locks">
            {SORTS.map((s) => (
              <button key={s.key} type="button" className={sort === s.key ? "on" : ""} aria-pressed={sort === s.key} onClick={() => setSort(s.key)}>
                {s.label}
              </button>
            ))}
          </div>
          <label className="search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="muted" aria-hidden>
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-4-4" />
            </svg>
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search coin or ticker" aria-label="Search locks" />
          </label>
        </div>
      )}

      {!DEPLOYED ? (
        <>
          <div className="feed">
            {EXAMPLES.map((e) => (
              <FeedCard key={e.symbol} {...e} />
            ))}
          </div>
          <p className="hint">
            Example cards. The vault contracts aren't deployed on Base yet; this feed fills with real locks once they
            are.
          </p>
        </>
      ) : isLoading ? (
        <div className="empty">
          <p>Loading the latest locks…</p>
        </div>
      ) : locks.length === 0 ? (
        <div className="empty">
          <h3>No locks yet</h3>
          <p>Be the first: launch a coin and lock part of your buy, or lock a Clanker v5 coin you hold.</p>
          <a className="btn btn-primary" href="#/launch">
            Launch a coin
          </a>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty">
          <p>No coin in the feed matches “{query}”.</p>
        </div>
      ) : (
        <div className="feed">
          {shown.map((l) => (
            <FeedCard key={l.id.toString()} {...toCard(l)} />
          ))}
        </div>
      )}

      <div className="sec-title">
        <h2>How it works</h2>
        <a href="#/how">Details →</a>
      </div>
      <div className="how">
        <div>
          <span className="n">01</span>
          <h3>Launch or bring a coin</h3>
          <p>Launch on Clanker v5 with a first buy, or lock any Clanker v5 coin you hold.</p>
        </div>
        <div>
          <span className="n">02</span>
          <h3>Lock it</h3>
          <p>Cliff lock or vest, 1 day and up. Nobody can pull it early, not even us.</p>
        </div>
        <div>
          <span className="n">03</span>
          <h3>Claim ETH</h3>
          <p>Every trade pays the vault. Your cut is claimable whenever you want.</p>
        </div>
      </div>
    </div>
  );
}
