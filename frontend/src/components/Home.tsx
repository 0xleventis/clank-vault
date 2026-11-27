import { useMemo, useState } from "react";
import { DEPLOYED } from "../contracts";
import { compactTokens, eth, shortAddress } from "../lib/format";
import { FEED_SIZE, ago, earned, progress, timeLeft, useFeedLocks, vaultHref, type LockView } from "../lib/locks";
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
    href: vaultHref(l.id),
  };
}

export function Home() {
  const { locks, count, isLoading } = useFeedLocks();
  const [sort, setSort] = useState<Sort>("new");
  const [query, setQuery] = useState("");

  const total = useMemo(() => locks.reduce((s, l) => s + earned(l), 0n), [locks]);
  const coins = useMemo(() => new Set(locks.map((l) => l.token.toLowerCase())).size, [locks]);
  const newestId = useMemo(
    () => locks.reduce<bigint | undefined>((m, l) => (m === undefined || l.id > m ? l.id : m), undefined),
    [locks],
  );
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

  const badge = (l: LockView): FeedCardProps["badge"] =>
    l.id === newestId ? "new" : top && l.id === top.id ? "hot" : undefined;

  return (
    <div className="page">
      <section className="hero">
        <h1>
          Lock your bags.{" "}
          <span className="l2">
            Keep the{" "}
            <span className="u">
              dividends.
              <svg viewBox="0 0 400 30" preserveAspectRatio="none" aria-hidden>
                <path d="M4 18 C 80 4, 160 28, 240 14 S 360 6, 396 16" />
              </svg>
            </span>
          </span>
        </h1>
        <div className="st st-lock" aria-hidden>
          <svg width="40" height="46" viewBox="0 0 16 18">
            <rect x="1" y="7" width="14" height="10" rx="3" fill="#fff" />
            <path d="M4 7V5a4 4 0 0 1 8 0v2" fill="none" stroke="#fff" strokeWidth="2.2" />
            <circle cx="8" cy="12" r="1.6" fill="#2457ff" />
          </svg>
        </div>
        <div className="st st-eth" aria-hidden>
          Ξ
        </div>
        <div className="st st-fee" aria-hidden>
          0% fee<small>dividends are yours</small>
        </div>
        <div className="st st-stamp" aria-hidden>
          Built on <b>Clanker v5</b> · Base
        </div>
        <div className="hero-row">
          <div>
            <p className="lead">
              Lock your Clanker/Base tokens with holders rewards configured and still earn holder’s rewards dividends
              from the locked supply on base.
            </p>
            <p className="callout">Other vaults won’t let you claim those rewards.</p>
          </div>
          <div className="cta">
            <a className="btn btn-primary btn-lg" href="#/launch">
              Launch a coin →
            </a>
            <a className="btn btn-lg" href="#/lock">
              Lock a coin
            </a>
          </div>
        </div>
      </section>

      <TokenAddress />

      <div className="bands" aria-hidden>
        <div className="band b2">
          <div>{marquee(["0% vault fee", "Holder rewards", "Locked supply earns", "$VAULT on Base"])}</div>
        </div>
        <div className="band b1">
          <div>{marquee(["Lock", "Earn ETH", "Claim any time", "Built on Clanker v5"])}</div>
        </div>
      </div>

      <div>
        <div className="tiles">
          <div>
            <span>ETH earned by the latest {FEED_SIZE} locks</span>
            <b>{DEPLOYED ? eth(total) : "—"}</b>
            {DEPLOYED ? (
              <span className="live">
                <span className="pulse" />
                Live on Base
              </span>
            ) : (
              <span className="live off">
                <span className="pulse" />
                Opening soon
              </span>
            )}
          </div>
          <div>
            <span>Locks created</span>
            <b>{count === undefined ? "—" : count.toLocaleString()}</b>
          </div>
          <div>
            <span>Coins in the latest {FEED_SIZE}</span>
            <b>{DEPLOYED ? coins : "—"}</b>
          </div>
          <div>
            <span>Vault fee</span>
            <b>0%</b>
          </div>
        </div>

        {top && (
          <a className="king" href={vaultHref(top.id)}>
            <span className="crown-ico" aria-hidden>
              👑
            </span>
            <Avatar image={top.image} symbol={top.symbol} size={84} />
            <div>
              <span className="crown">Top earner in the feed</span>
              <h3 className="ellipsis">
                {top.name || `$${top.symbol}`}
                <small>${top.symbol}</small>
              </h3>
            </div>
            <div className="nums">
              <div className="g">
                <span>Earned by lockers</span>
                <b>{eth(earned(top))}</b>
              </div>
              <div>
                <span>Locked</span>
                <b>{compactTokens(top.amount - top.released)}</b>
              </div>
              <div>
                <span>Unlocks in</span>
                <b>{timeLeft(top.end).replace(/ left$/, "")}</b>
              </div>
            </div>
          </a>
        )}
      </div>

      <div className="sec">
        <h2>
          Fresh <span className="hl">locks</span>
        </h2>
        {DEPLOYED && (
          <div className="filters" role="group" aria-label="Sort locks">
            {SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                className={sort === s.key ? "on" : ""}
                aria-pressed={sort === s.key}
                onClick={() => setSort(s.key)}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {DEPLOYED && locks.length > 0 && (
        <label className="search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" />
          </svg>
          <input
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search coin or ticker"
            aria-label="Search locks"
          />
        </label>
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
            <FeedCard key={l.id.toString()} {...toCard(l)} badge={badge(l)} />
          ))}
        </div>
      )}

      <div className="sec">
        <h2>
          How it <span className="hl">works</span>
        </h2>
        <a className="btn btn-sm" href="#/how">
          Details →
        </a>
      </div>
      <div className="how">
        <div>
          <span className="n">1</span>
          <svg className="ico" viewBox="0 0 56 56" aria-hidden>
            <rect x="3" y="3" width="50" height="50" rx="14" fill="#dfe7ff" stroke="#0a0c1f" strokeWidth="3" />
            <path d="M28 14c7 5 10 12 10 19l-5 5h-10l-5-5c0-7 3-14 10-19z" fill="#2457ff" stroke="#0a0c1f" strokeWidth="3" strokeLinejoin="round" />
            <circle cx="28" cy="27" r="4" fill="#d8ff3d" stroke="#0a0c1f" strokeWidth="2.5" />
          </svg>
          <h3>Launch or bring a coin</h3>
          <p>Launch on Clanker v5 with a first buy, or lock any Clanker v5 coin you hold.</p>
        </div>
        <div>
          <span className="n">2</span>
          <svg className="ico" viewBox="0 0 56 56" aria-hidden>
            <rect x="3" y="3" width="50" height="50" rx="14" fill="#d8ff3d" stroke="#0a0c1f" strokeWidth="3" />
            <path d="M20 26v-5a8 8 0 0 1 16 0v5" fill="none" stroke="#0a0c1f" strokeWidth="3.5" />
            <rect x="15" y="25" width="26" height="19" rx="5" fill="#2457ff" stroke="#0a0c1f" strokeWidth="3" />
            <circle cx="28" cy="34" r="3" fill="#fff" />
          </svg>
          <h3>Lock it</h3>
          <p>Cliff lock or vest, 1 day and up. Nobody can pull it early, not even us.</p>
        </div>
        <div>
          <span className="n">3</span>
          <svg className="ico" viewBox="0 0 56 56" aria-hidden>
            <rect x="3" y="3" width="50" height="50" rx="14" fill="#dfe7ff" stroke="#0a0c1f" strokeWidth="3" />
            <circle cx="28" cy="28" r="14" fill="#d8ff3d" stroke="#0a0c1f" strokeWidth="3" />
            <path d="M28 19 l-6 9 6 4 6-4z M22 30 l6 7 6-7 -6 3.5z" fill="#0a0c1f" />
          </svg>
          <h3>Claim ETH</h3>
          <p>Every trade pays the vault. Your cut is claimable whenever you want.</p>
        </div>
      </div>

      <section className="closer">
        <div>
          <h2>
            Got a Clanker coin? <span>Lock it.</span>
          </h2>
          <p>Your locked supply keeps earning holder rewards. Claim them in ETH whenever you like.</p>
          <div className="cta">
            <a className="btn btn-lime btn-lg" href="#/lock">
              Lock a coin
            </a>
            <a className="btn btn-lg" href="#/launch">
              Launch a coin
            </a>
          </div>
        </div>
        <figure className="robot">
          <img src="/clanker-robot.webp" alt="The Clanker robot waving" width={410} height={460} loading="lazy" />
          <figcaption className="bubble">gm, lockers 👋</figcaption>
        </figure>
      </section>
    </div>
  );
}

/** Marquee words repeated enough to loop seamlessly (the track scrolls by half its width). */
function marquee(words: string[]) {
  return Array.from({ length: 4 }, (_, r) => words.map((w) => <span key={`${r}-${w}`}>{w}</span>));
}
