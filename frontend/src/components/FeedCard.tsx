import { Avatar } from "./Avatar";

export type FeedCardProps = {
  symbol: string;
  name: string;
  image?: string;
  vesting: boolean;
  /** Second line under the name, e.g. "$TIDE · 95M locked". */
  sub: string;
  /** 0..1 share of the schedule elapsed. */
  progress: number;
  meta: string[];
  earned: string;
  ready: string;
  href?: string;
  example?: boolean;
  /** Starburst sticker on the card: the newest lock, or the top earner. */
  badge?: "new" | "hot";
};

const BURST = "30,1 36,12 48,7 46,20 59,22 50,31 58,42 45,43 46,56 34,50 30,59 25,50 13,56 14,43 2,42 10,31 1,22 14,20 12,7 24,12";

/** A coin in the lock feed. Also used as the live preview on the Launch page. */
export function FeedCard(p: FeedCardProps) {
  const body = (
    <>
      {p.badge && (
        <span className={`burst ${p.badge}`}>
          <svg viewBox="0 0 60 60" aria-hidden>
            <polygon points={BURST} />
          </svg>
          <span>{p.badge === "new" ? "New" : "Hot"}</span>
        </span>
      )}
      <Avatar image={p.image} symbol={p.symbol} size={70} />
      <div>
        <div className="lc-top">
          <div>
            <h3 className="ellipsis">{p.name || `$${p.symbol}`}</h3>
            <span className="tk ellipsis">{p.sub}</span>
          </div>
          <span className={`tag${p.vesting ? " vest" : ""}`}>{p.example ? "Example" : p.vesting ? "Vest" : "Lock"}</span>
        </div>
        <div className="bar">
          <i style={{ width: `${(Math.min(1, Math.max(0, p.progress)) * 100).toFixed(1)}%` }} />
        </div>
        <div className="lc-meta">
          {p.meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
        <div className="lc-money">
          <span>
            <span className="lbl">earned </span>
            <span className="paid">{p.earned}</span>
          </span>
          <span className="lbl">{p.ready} ready</span>
        </div>
      </div>
    </>
  );
  const cls = `lc${p.example ? " example" : ""}`;
  return p.href ? (
    <a className={cls} href={p.href}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}
