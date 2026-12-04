import { useMemo } from "react";
import { useAccount, useReadContract } from "wagmi";
import { loansAbi, marketAbi } from "../abis";
import { addressUrl, appChain, explorerName } from "../chain";
import { DEPLOYED, LOANS, MARKET, VAULT } from "../contracts";
import { useOpenListings } from "../lib/market";
import { discountPct, usePrices, worthWei } from "../lib/prices";
import { ListingCard, MyListingRow } from "./Market";
import { SellLockPanel } from "./Sell";
import { BorrowPanel, LoanCard, MyLoanRow } from "./Loans";
import { LOAN_STATUS, useLiveLoans } from "../lib/loans";
import { useCopy } from "../lib/copy";
import { compactTokens, eth, shortAddress } from "../lib/format";
import { dateText, earned, progress, timeLeft, useLocks, useRecentLockIds, vaultUrl, type LockView } from "../lib/locks";
import { Avatar } from "./Avatar";
import { LockRow } from "./LockRow";

const ID_RE = /^\d{1,12}$/;

/** #/v/<id>: one lock's public page (schedule, dividends, addresses), with a copyable link. */
export function VaultPage({ rawId }: { rawId: string }) {
  const id = useMemo(() => (ID_RE.test(rawId) ? BigInt(rawId) : undefined), [rawId]);
  const { count } = useRecentLockIds(0);
  const exists = id !== undefined && count !== undefined && id < count;
  const ids = useMemo(() => (exists ? [id!] : undefined), [exists, id]);
  const { locks } = useLocks(ids);
  const lock = locks[0];

  if (!DEPLOYED) return <Message title="Vault not found" text="The vault contracts aren't deployed on this network." />;
  if (id === undefined) return <Message title="Vault not found" text="That link doesn't point to a vault." />;
  if (count !== undefined && !exists)
    return (
      <Message
        title={`Vault #${rawId} doesn't exist`}
        text={count === 0n ? "No vaults have been created yet." : `Vaults so far go from #0 to #${(count - 1n).toString()}. Check the link.`}
      />
    );
  if (!lock)
    return (
      <div className="page">
        <Back />
        <div className="empty">
          <p>Loading vault #{rawId}…</p>
        </div>
      </div>
    );
  return <Details lock={lock} />;
}

function Back() {
  return (
    <a className="back" href="#/">
      ← Feed
    </a>
  );
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div className="page">
      <Back />
      <div className="empty">
        <h3>{title}</h3>
        <p>{text}</p>
        <a className="btn btn-primary" href="#/">
          Back to the feed
        </a>
      </div>
    </div>
  );
}

function Details({ lock }: { lock: LockView }) {
  const { address } = useAccount();
  const link = useCopy();
  const mine = address?.toLowerCase() === lock.owner.toLowerCase();
  const url = vaultUrl(lock.id);
  const now = Date.now() / 1000;
  const unlocked = now >= lock.end;
  const p = progress(lock, now);
  const remaining = lock.amount - lock.released;
  const title = lock.name || `$${lock.symbol}`;
  const shareText = `${title} ($${lock.symbol}) is locked in Clank Vault and has earned ${eth(earned(lock))} for its locker.`;

  return (
    <div className="page">
      <Back />

      <section className="vp-head">
        <Avatar image={lock.image} symbol={lock.symbol} size={96} />
        <div className="vp-title">
          <span className="vp-id mono">Vault #{lock.id.toString()}</span>
          <h1 className="ellipsis">{title}</h1>
          <div className="row" style={{ gap: 8 }}>
            <span className="mono muted">${lock.symbol}</span>
            <span className={`tag${lock.vesting ? " vest" : ""}`}>{lock.vesting ? "Vest" : "Lock"}</span>
            {mine && <span className="tag mine">Yours</span>}
          </div>
        </div>
        <div className="vp-share">
          <button type="button" className="btn btn-primary" onClick={() => link.copy(url)} aria-live="polite">
            {link.copied ? "Link copied ✓" : "Copy vault link"}
          </button>
          <a
            className="btn"
            href={`https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(url)}`}
            target="_blank"
            rel="noreferrer"
          >
            Share on X
          </a>
        </div>
      </section>

      <section className="panel">
        <div className="vp-sched">
          <div>
            <span className="hint">{lock.vesting ? "Vesting" : "Locked until"}</span>
            <b>{unlocked ? "Fully unlocked" : timeLeft(lock.end)}</b>
          </div>
          <span className="hint mono">{(p * 100).toFixed(1)}%</span>
        </div>
        <div className="bar" style={{ marginTop: 0, height: 8 }}>
          <i style={{ width: `${(p * 100).toFixed(1)}%` }} />
        </div>
        <div className="vp-dates hint">
          <span>Started {dateText(lock.start)}</span>
          <span>{unlocked ? "Unlocked" : "Unlocks"} {dateText(lock.end)}</span>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {lock.vesting
            ? "Tokens unlock gradually from start to end. Nobody can withdraw them faster, not even the vault."
            : "Every token stays locked until the end date. Nobody can withdraw early, not even the vault."}
        </p>
      </section>

      <section className="vp-stats">
        <Stat label="Earned by this lock" value={eth(earned(lock))} green />
        <Stat label="Ready to claim" value={eth(lock.claimable)} green />
        <Stat label="Already claimed" value={eth(lock.claimed)} />
        <Stat label="Still locked" value={`${compactTokens(remaining)} $${lock.symbol}`} />
        <Stat label="Originally locked" value={`${compactTokens(lock.amount)} $${lock.symbol}`} />
        <Stat label="Withdrawn" value={`${compactTokens(lock.released)} $${lock.symbol}`} />
      </section>

      <section className="panel vp-kv">
        <Row label="Owner" value={lock.owner} href={addressUrl(lock.owner)} />
        <Row label="Coin contract" value={lock.token} href={addressUrl(lock.token)} />
        <Row label="Vault link" value={url} />
      </section>

      {mine && (
        <section className="vp-manage">
          <h2>Manage your lock</h2>
          <LockRow lock={lock} />
        </section>
      )}

      <MarketSection lock={lock} mine={mine} />
    </div>
  );
}

/** For sale: the listing (buy, or manage it if it's yours). Not listed: a sell panel for the owner. */
function MarketSection({ lock, mine }: { lock: LockView; mine: boolean }) {
  const { address } = useAccount();
  const { data: marketBox } = useReadContract({
    address: MARKET,
    abi: marketAbi,
    functionName: "boxOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: !!MARKET && !!address },
  });
  const { data: loansBox } = useReadContract({
    address: LOANS,
    abi: loansAbi,
    functionName: "boxOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: !!LOANS && !!address },
  });
  const owner = lock.owner.toLowerCase();
  const listedHere = !!MARKET && owner === MARKET.toLowerCase();
  const onLoan = !!LOANS && owner === LOANS.toLowerCase();
  const { listings } = useOpenListings();
  const { loans } = useLiveLoans();
  const isThis = (p?: { kind: string; assetId: bigint; collection: string }) =>
    p?.kind === "vault" && p.assetId === lock.id && p.collection.toLowerCase() === VAULT?.toLowerCase();
  const listing = listedHere ? listings.find((l) => isThis(l.position)) : undefined;
  const loan = onLoan ? loans.find((l) => isThis(l.position)) : undefined;
  const { data: prices } = usePrices([lock.token]);
  const worth = worthWei(prices, lock.token, lock.amount - lock.released, 18);
  const me = address?.toLowerCase();

  if (listing?.position) {
    return (
      <section className="vp-manage">
        <h2>For sale</h2>
        {me === listing.seller.toLowerCase() ? (
          <MyListingRow l={listing} worth={worth} />
        ) : (
          <div style={{ maxWidth: 420 }}>
            <ListingCard l={listing} worth={worth} off={discountPct(listing.price, worth)} prices={prices} />
          </div>
        )}
      </section>
    );
  }
  if (loan?.position) {
    const involved = me === loan.borrower.toLowerCase() || me === loan.lender.toLowerCase();
    return (
      <section className="vp-manage">
        <h2>{loan.status === LOAN_STATUS.Open ? "Collateral for a loan request" : "Collateral for a loan"}</h2>
        {involved ? (
          <MyLoanRow loan={loan} />
        ) : loan.status === LOAN_STATUS.Open ? (
          <div style={{ maxWidth: 420 }}>
            <LoanCard loan={loan} prices={prices} />
          </div>
        ) : (
          <p className="hint">On loan until {dateText(loan.deadline)}.</p>
        )}
      </section>
    );
  }
  const inMarketBox = !!marketBox && owner === marketBox.toLowerCase();
  const inLoansBox = !!loansBox && owner === loansBox.toLowerCase();
  if (!mine && !inMarketBox && !inLoansBox) return null;
  return (
    <>
      {(mine || inMarketBox) && <SellLockPanel lock={lock} />}
      {(mine || inLoansBox) && <BorrowPanel kind="vault" collection={VAULT!} assetId={lock.id} worth={worth} owner={lock.owner} />}
    </>
  );
}

function Stat({ label, value, green }: { label: string; value: string; green?: boolean }) {
  return (
    <div>
      <span>{label}</span>
      <b className={green ? "green" : undefined}>{value}</b>
    </div>
  );
}

function Row({ label, value, href }: { label: string; value: string; href?: string }) {
  const c = useCopy();
  return (
    <div className="kv-row">
      <span className="hint">{label}</span>
      <span className="mono kv-val" title={value}>
        {value.startsWith("0x") ? shortAddress(value) : value}
      </span>
      <div className="kv-acts">
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => c.copy(value)} aria-label={`Copy ${label.toLowerCase()}`}>
          {c.copied ? "Copied" : "Copy"}
        </button>
        {href && (
          <a className="btn btn-sm btn-ghost" href={href} target="_blank" rel="noreferrer">
            {explorerName} ↗
          </a>
        )}
      </div>
    </div>
  );
}
