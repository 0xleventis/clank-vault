import { compactTokens, eth, shortAddress } from "../lib/format";
import { useFeedLocks, type LockView } from "../lib/locks";

function items(locks: LockView[], prefix: string) {
  return locks.flatMap((l) => {
    const out = [
      <span className="ticker-item" key={`${prefix}l${l.id}`}>
        <span className="k-lock">{l.vesting ? "VEST" : "LOCK"}</span>
        <b>{shortAddress(l.owner)}</b> locked <b>{compactTokens(l.amount)} ${l.symbol}</b>
      </span>,
    ];
    if (l.claimed > 0n)
      out.push(
        <span className="ticker-item" key={`${prefix}c${l.id}`}>
          <span className="k-eth">PAID</span>
          <b>#{l.id.toString()}</b> has claimed <b className="k-eth">{eth(l.claimed)}</b> from ${l.symbol}
        </span>,
      );
    return out;
  });
}

/** Scrolling strip of the newest locks and what they've paid. Hidden until there are locks to show. */
export function Ticker() {
  const { locks } = useFeedLocks();
  if (locks.length === 0) return null;
  // The list is rendered twice so the loop scrolls seamlessly; the copy is hidden from screen readers.
  return (
    <div className="ticker" aria-label="Recent locks">
      <div className="ticker-track">
        {items(locks, "a")}
        <span aria-hidden style={{ display: "contents" }}>
          {items(locks, "b")}
        </span>
      </div>
    </div>
  );
}
