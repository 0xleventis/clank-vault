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
};

/** A coin in the lock feed. Also used as the live preview on the Launch page. */
export function FeedCard(p: FeedCardProps) {
  const body = (
    <>
      <Avatar image={p.image} symbol={p.symbol} size={76} />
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
    <a className={cls} href={p.href} target="_blank" rel="noreferrer">
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}
