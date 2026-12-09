import { useMemo, useState } from "react";
import { parseEther } from "viem";
import { useAccount, useWriteContract } from "wagmi";
import { marketAbi } from "../abis";
import { ANY_MARKET, BANKR_VAULT } from "../contracts";
import { appChain } from "../chain";
import { compactUnits, eth, shortAddress } from "../lib/format";
import { discountPct, thinLiquidity, usdText, usePrices, worthWei, type Prices } from "../lib/prices";
import { addressUrl } from "../chain";
import { sellerGets, useOpenListings, type ListingView } from "../lib/market";
import { ago, dateText, timeLeft } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { Avatar } from "./Avatar";
import { LoansBoard } from "./Loans";

type Sort = "discount" | "cheap" | "new" | "soon";
const SORTS: { key: Sort; label: string }[] = [
  { key: "discount", label: "Biggest discount" },
  { key: "cheap", label: "Lowest price" },
  { key: "new", label: "Newest" },
  { key: "soon", label: "Unlocks soonest" },
];
type Source = "all" | "vault" | "sablier";

/** #/market: locked positions for sale, priced in ETH, with their discount to today's market value. */
export function Market({ tab = "sale" }: { tab?: "sale" | "loans" }) {
  const { address } = useAccount();
  const { listings, isLoading } = useOpenListings();
  const tokens = useMemo(() => listings.flatMap((l) => (l.position ? [l.position.token] : [])), [listings]);
  const { data: prices } = usePrices(tokens);
  const [sort, setSort] = useState<Sort>("discount");
  const [source, setSource] = useState<Source>("all");

  const rows = useMemo(() => {
    const withWorth = listings
      .filter((l) => l.position)
      .map((l) => {
        const p = l.position!;
        const worth = worthWei(prices, p.token, p.amount, p.decimals);
        return { l, worth, off: discountPct(l.price, worth) };
      });
    const now = Date.now() / 1000;
    return withWorth
      .filter((r) => source === "all" || r.l.position!.kind === source)
      .sort((a, b) => {
        if (sort === "discount") return (b.off ?? -Infinity) - (a.off ?? -Infinity);
        if (sort === "cheap") return a.l.price < b.l.price ? -1 : a.l.price > b.l.price ? 1 : 0;
        if (sort === "new") return b.l.listedAt - a.l.listedAt;
        const ea = a.l.position!.end <= now ? Infinity : a.l.position!.end;
        const eb = b.l.position!.end <= now ? Infinity : b.l.position!.end;
        return ea - eb;
      });
  }, [listings, prices, sort, source]);

  const mine = rows.filter((r) => address && r.l.seller.toLowerCase() === address.toLowerCase());

  return (
    <div className="page">
      <div className="page-h">
        <h1>Market</h1>
        <p>
          Buy locked bags below market price, sell yours for ETH now, or borrow ETH against them instead of waiting
          for the unlock. Clank Vault locks keep earning ETH dividends for whoever holds them.
        </p>
        <div className="row" style={{ gap: 8, marginTop: 6 }}>
          <a className="btn btn-primary" href="#/vault">
            Sell or borrow against a vault lock
          </a>
          {BANKR_VAULT && (
            <a className="btn" href="#/bankr">
              Sell or borrow against a Bankr lock
            </a>
          )}
          <a className="btn" href="#/market/sell">
            Use a Sablier stream
          </a>
        </div>
      </div>

      <div className="filters" role="tablist" aria-label="Market sections">
        <a role="tab" className={tab === "sale" ? "on" : ""} aria-selected={tab === "sale"} href="#/market">
          For sale
        </a>
        <a role="tab" className={tab === "loans" ? "on" : ""} aria-selected={tab === "loans"} href="#/market/loans">
          Loans
        </a>
      </div>

      {tab === "loans" ? (
        <LoansBoard />
      ) : !ANY_MARKET ? (
        <div className="empty">
          <h3>Opening soon</h3>
          <p>The market contract isn't deployed yet. Listings will appear here once it is.</p>
        </div>
      ) : (
        <>
          {mine.length > 0 && (
            <section className="mk-mine">
              <h2>Your listings</h2>
              {mine.map((r) => (
                <MyListingRow key={r.l.id.toString()} l={r.l} worth={r.worth} />
              ))}
            </section>
          )}

          <div className="feed-bar">
            <div className="filters" role="group" aria-label="Sort listings">
              {SORTS.map((s) => (
                <button key={s.key} type="button" className={sort === s.key ? "on" : ""} aria-pressed={sort === s.key} onClick={() => setSort(s.key)}>
                  {s.label}
                </button>
              ))}
            </div>
            <div className="filters" role="group" aria-label="Filter by source">
              {(["all", "vault", "sablier"] as Source[]).map((s) => (
                <button key={s} type="button" className={source === s ? "on" : ""} aria-pressed={source === s} onClick={() => setSource(s)}>
                  {s === "all" ? "All" : s === "vault" ? "Vault locks" : "Sablier"}
                </button>
              ))}
            </div>
          </div>

          {isLoading ? (
            <div className="empty">
              <p>Loading listings…</p>
            </div>
          ) : rows.length === 0 ? (
            <div className="empty">
              <h3>Nothing for sale yet</h3>
              <p>List a lock from its vault page, or a Sablier stream, and it shows up here.</p>
            </div>
          ) : (
            <div className="feed">
              {rows.map((r) => (
                <ListingCard key={r.l.id.toString()} l={r.l} worth={r.worth} off={r.off} prices={prices} />
              ))}
            </div>
          )}
          <p className="hint">
            Market values use DexScreener prices and are estimates. Locked tokens can't be sold until they unlock;
            check the unlock date and the coin's liquidity before you buy. 10% of each sale goes to the platform.
          </p>
        </>
      )}
    </div>
  );
}

export function ListingCard({
  l,
  worth,
  off,
  prices,
}: {
  l: ListingView;
  worth: bigint | undefined;
  off: number | undefined;
  prices?: Prices;
}) {
  const p = l.position!;
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const now = Date.now() / 1000;
  const own = address?.toLowerCase() === l.seller.toLowerCase();
  const thin = thinLiquidity(prices, p.token, worth);
  const buy = () =>
    tx.run(() =>
      writeContractAsync({
        address: l.market,
        abi: marketAbi,
        functionName: "buy",
        args: [l.id],
        value: l.price,
        chainId: appChain.id,
      }),
    );

  return (
    <article className="mk-card">
      <a className="mk-top" href={p.href} target={p.external ? "_blank" : undefined} rel={p.external ? "noreferrer" : undefined}>
        <Avatar image={p.image} symbol={p.symbol} size={56} />
        <div className="mk-title">
          <h3 className="ellipsis">{p.name || `$${p.symbol}`}</h3>
          <span className="tk ellipsis">
            {compactUnits(p.amount, p.decimals)} ${p.symbol}
          </span>
        </div>
        <span className={`tag${p.kind === "sablier" ? " vest" : ""}`}>{p.kind === "sablier" ? "Sablier" : p.vesting ? "Vest" : "Lock"}</span>
      </a>

      <div className="mk-price">
        <div>
          <span className="hint">Price</span>
          <b className="mono">{eth(l.price)}</b>
        </div>
        <div className="mk-worth">
          {off === undefined ? (
            <span className="hint">No market price</span>
          ) : (
            <>
              <span className="hint">Worth ≈ {eth(worth!)}</span>
              <span className={off > 0 ? "mk-off" : "mk-over"}>{off > 0 ? `${off.toFixed(0)}% off` : `${Math.abs(off).toFixed(0)}% above`}</span>
            </>
          )}
        </div>
      </div>

      {thin !== undefined && (
        <p className="mk-warn">
          Thin liquidity: the pool holds only {usdText(thin)}, so this many tokens can't be sold near that price,
          and the price is easy to push up.
        </p>
      )}

      <div className="lc-meta">
        <a className="mono" href={addressUrl(p.token)} target="_blank" rel="noreferrer" title={p.token}>
          token {shortAddress(p.token)} ↗
        </a>
        <span>{p.end <= now ? "Unlocked" : `${timeLeft(p.end).replace(/ \d+h left$/, " left")} · ${dateText(p.end)}`}</span>
        <span>{p.source}</span>
        {p.earnsEth && <span className="green">Earns ETH</span>}
        <span>
          by {shortAddress(l.seller)} · {ago(l.listedAt)}
        </span>
      </div>

      {own ? (
        <a className="btn btn-sm" href="#/market">
          Your listing
        </a>
      ) : (
        <WalletGate>
          <button className="btn btn-primary full" disabled={tx.busy} onClick={buy}>
            Buy for {eth(l.price)}
          </button>
        </WalletGate>
      )}
      <TxStatus state={tx.state} />
    </article>
  );
}

/** One of the connected wallet's listings: change the price or take it down. */
export function MyListingRow({ l, worth }: { l: ListingView; worth: bigint | undefined }) {
  const p = l.position!;
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [price, setPrice] = useState("");
  let next: bigint | undefined;
  try {
    next = price ? parseEther(price) : undefined;
  } catch {
    next = undefined;
  }

  const setNewPrice = () =>
    tx.run(
      () =>
        writeContractAsync({ address: l.market, abi: marketAbi, functionName: "setPrice", args: [l.id, next!], chainId: appChain.id }),
      () => setPrice(""),
    );
  const cancel = () =>
    tx.run(() => writeContractAsync({ address: l.market, abi: marketAbi, functionName: "cancel", args: [l.id], chainId: appChain.id }));

  return (
    <div className="mk-row">
      <Avatar image={p.image} symbol={p.symbol} size={40} />
      <div className="mk-row-main">
        <b className="ellipsis">{p.name || `$${p.symbol}`}</b>
        <span className="hint">
          Listed at {eth(l.price)} · you get {eth(sellerGets(l.price))}
          {worth ? ` · worth ≈ ${eth(worth)}` : ""}
        </span>
      </div>
      <div className="mk-row-acts">
        <input className="input" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="New price (ETH)" inputMode="decimal" aria-label="New price in ETH" />
        <button className="btn btn-sm" disabled={tx.busy || !next || next === 0n} onClick={setNewPrice}>
          Update
        </button>
        <button className="btn btn-sm btn-ghost" disabled={tx.busy} onClick={cancel}>
          Cancel listing
        </button>
      </div>
      <TxStatus state={tx.state} />
    </div>
  );
}
