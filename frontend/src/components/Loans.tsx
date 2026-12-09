import { useMemo, useState } from "react";
import { formatEther, parseEther, type Address } from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { loansAbi, vaultAbi } from "../abis";
import { sablierAbi } from "../extAbis";
import { ANY_LOANS, LOANS, LOAN_CAP_WEI, LOAN_DAYS } from "../contracts";
import { addressUrl, appChain } from "../chain";
import { compactUnits, eth, shortAddress } from "../lib/format";
import { discountPct, thinLiquidity, usdText, usePrices, worthWei, type Prices } from "../lib/prices";
import { LOAN_STATUS, days, lenderGets, loanRates, useLiveLoans, type LoanView } from "../lib/loans";
import { dateText, timeLeft } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { Avatar } from "./Avatar";

const pctText = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: n < 10 ? 1 : 0 })}%`;

/** The Loans tab of the Market page: your loans, then open requests a lender can fund. */
export function LoansBoard() {
  const { address } = useAccount();
  const { loans, isLoading } = useLiveLoans();
  const tokens = useMemo(() => loans.flatMap((l) => (l.position ? [l.position.token] : [])), [loans]);
  const { data: prices } = usePrices(tokens);
  const me = address?.toLowerCase();
  const mine = loans.filter((l) => l.position && (l.borrower.toLowerCase() === me || l.lender.toLowerCase() === me));
  const open = loans.filter((l) => l.position && l.status === LOAN_STATUS.Open);

  if (!ANY_LOANS)
    return (
      <div className="empty">
        <h3>Loans open soon</h3>
        <p>The loans contract isn't deployed yet. Requests will appear here once it is.</p>
      </div>
    );

  return (
    <>
      {mine.length > 0 && (
        <section className="mk-mine">
          <h2>Your loans</h2>
          {mine.map((l) => (
            <MyLoanRow key={l.id.toString()} loan={l} />
          ))}
        </section>
      )}
      {isLoading ? (
        <div className="empty">
          <p>Loading loan requests…</p>
        </div>
      ) : open.length === 0 ? (
        <div className="empty">
          <h3>No loan requests yet</h3>
          <p>Borrow against a lock from its vault page, or against a Sablier stream, and it shows up here.</p>
        </div>
      ) : (
        <div className="feed">
          {open.map((l) => (
            <LoanCard key={l.id.toString()} loan={l} prices={prices} />
          ))}
        </div>
      )}
      <p className="hint">
        Loans are peer to peer, with no price feed and no liquidations: if the borrower doesn't repay by the deadline,
        the lender takes the collateral. Locked tokens can't be sold before they unlock, so check the unlock date and
        the coin's liquidity. 10% of the interest goes to the platform.
      </p>
    </>
  );
}

function Collateral({ loan, prices }: { loan: LoanView; prices?: Prices }) {
  const p = loan.position!;
  const worth = worthWei(prices, p.token, p.amount, p.decimals);
  const thin = thinLiquidity(prices, p.token, worth);
  const now = Date.now() / 1000;
  return (
    <>
      <a className="mk-top" href={p.href} target={p.external ? "_blank" : undefined} rel={p.external ? "noreferrer" : undefined}>
        <Avatar image={p.image} symbol={p.symbol} size={56} />
        <div className="mk-title">
          <h3 className="ellipsis">{p.name || `$${p.symbol}`}</h3>
          <span className="tk ellipsis">
            {compactUnits(p.amount, p.decimals)} ${p.symbol}
            {worth ? ` · worth ≈ ${eth(worth)}` : " · no market price"}
          </span>
        </div>
        <span className={`tag${p.kind === "sablier" ? " vest" : ""}`}>{p.kind === "sablier" ? "Sablier" : p.vesting ? "Vest" : "Lock"}</span>
      </a>
      {thin !== undefined && (
        <p className="mk-warn">
          Thin liquidity: the pool holds only {usdText(thin)}, so these tokens can't be sold near that value.
        </p>
      )}
      <div className="lc-meta">
        <a className="mono" href={addressUrl(p.token)} target="_blank" rel="noreferrer" title={p.token}>
          token {shortAddress(p.token)} ↗
        </a>
        <span>{p.end <= now ? "Unlocked" : `unlocks ${dateText(p.end)}`}</span>
        <span>{p.source}</span>
        {p.earnsEth && <span className="green">Repays itself from ETH dividends</span>}
      </div>
    </>
  );
}

/** An open request a lender can fund. */
export function LoanCard({ loan, prices }: { loan: LoanView; prices?: Prices }) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const p = loan.position!;
  const worth = worthWei(prices, p.token, p.amount, p.decimals);
  const { pct, apr } = loanRates(loan.principal, loan.repayment, loan.duration);
  const ltv = worth ? 100 - (discountPct(loan.principal, worth) ?? 0) : undefined;
  const own = address?.toLowerCase() === loan.borrower.toLowerCase();
  const fund = () =>
    tx.run(() =>
      writeContractAsync({
        address: loan.loans,
        abi: loansAbi,
        functionName: "fund",
        args: [loan.id],
        value: loan.principal,
        chainId: appChain.id,
      }),
    );

  return (
    <article className="mk-card">
      <Collateral loan={loan} prices={prices} />
      <div className="ln-terms">
        <div>
          <span className="hint">Lend</span>
          <b className="mono">{eth(loan.principal)}</b>
        </div>
        <div>
          <span className="hint">Get back</span>
          <b className="mono">{eth(lenderGets(loan.principal, loan.repayment))}</b>
        </div>
        <div>
          <span className="hint">For</span>
          <b className="mono">{days(loan.duration)}d</b>
        </div>
      </div>
      <div className="lc-meta">
        <span>
          {pctText(pct)} interest · {pctText(apr)} APR
        </span>
        {ltv !== undefined && <span>loan is {pctText(ltv)} of collateral value</span>}
        <span>by {shortAddress(loan.borrower)}</span>
      </div>
      {own ? (
        <span className="hint">Your request</span>
      ) : (
        <WalletGate>
          <button className="btn btn-primary full" disabled={tx.busy} onClick={fund}>
            Lend {eth(loan.principal)}
          </button>
        </WalletGate>
      )}
      <TxStatus state={tx.state} />
    </article>
  );
}

/** A loan the connected wallet borrowed or lent: the actions that apply to it right now. */
export function MyLoanRow({ loan }: { loan: LoanView }) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [amount, setAmount] = useState("");
  const p = loan.position!;
  const now = Date.now() / 1000;
  const borrower = address?.toLowerCase() === loan.borrower.toLowerCase();
  const due = loan.status === LOAN_STATUS.Active && now > loan.deadline;
  let pay: bigint | undefined;
  try {
    pay = amount ? parseEther(amount) : loan.owed;
  } catch {
    pay = undefined;
  }
  const call = (functionName: "cancel" | "collect" | "claimDefault") =>
    tx.run(() => writeContractAsync({ address: loan.loans, abi: loansAbi, functionName, args: [loan.id], chainId: appChain.id }));
  const repay = () =>
    tx.run(
      () =>
        writeContractAsync({ address: loan.loans, abi: loansAbi, functionName: "repay", args: [loan.id], value: pay!, chainId: appChain.id }),
      () => setAmount(""),
    );

  let status: string;
  if (loan.status === LOAN_STATUS.Open) status = `Waiting for a lender · asking ${eth(loan.principal)}`;
  else if (due) status = `Past due · ${eth(loan.owed)} unpaid`;
  else status = `${eth(loan.owed)} owed · due ${dateText(loan.deadline)} (${timeLeft(loan.deadline)})`;

  return (
    <div className="mk-row">
      <Avatar image={p.image} symbol={p.symbol} size={40} />
      <div className="mk-row-main">
        <b className="ellipsis">
          {borrower ? "Borrowed against" : "Lent against"} {p.name || `$${p.symbol}`}
        </b>
        <span className="hint">{status}</span>
      </div>
      <div className="mk-row-acts">
        {loan.status === LOAN_STATUS.Open && borrower && (
          <button className="btn btn-sm btn-ghost" disabled={tx.busy} onClick={() => call("cancel")}>
            Cancel request
          </button>
        )}
        {loan.status === LOAN_STATUS.Active && p.earnsEth && (
          <button className="btn btn-sm" disabled={tx.busy} onClick={() => call("collect")} title="Claim the lock's ETH rewards into the debt">
            Collect rewards
          </button>
        )}
        {loan.status === LOAN_STATUS.Active && borrower && !due && (
          <>
            <input
              className="input"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={Number(formatEther(loan.owed)).toPrecision(4)}
              inputMode="decimal"
              aria-label="Amount to repay in ETH"
            />
            <button className="btn btn-sm btn-primary" disabled={tx.busy || !pay || pay === 0n} onClick={repay}>
              Repay
            </button>
          </>
        )}
        {due && !borrower && (
          <button className="btn btn-sm btn-primary" disabled={tx.busy} onClick={() => call("claimDefault")}>
            Take the collateral
          </button>
        )}
      </div>
      <TxStatus state={tx.state} />
    </div>
  );
}

const DURATIONS = [7, 14, 30, 60, 90];

/**
 * Borrow form for a vault lock (moves it to the loans box, then requests) or a Sablier stream (approves, then
 * requests). `worth` is the collateral's market value, for the loan-to-value hint.
 */
export function BorrowPanel(props: {
  kind: "vault" | "sablier";
  collection: Address;
  assetId: bigint;
  worth: bigint | undefined;
  /** Loans contract to use (default: Clank Vault's). For a vault lock, `collection` is that loans contract's vault. */
  loans?: Address;
  /** Vault lock whose rewards repay the loan (coin paying ETH). */
  earnsEth?: boolean;
  /** Vault lock: current owner (to know whether it's already in the box). Sablier: whether approved. */
  owner?: Address;
  approved?: boolean;
  onApproved?: () => void;
}) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [borrow, setBorrow] = useState("");
  const [interest, setInterest] = useState("5");
  const [dur, setDur] = useState(30);
  const ln = props.loans ?? LOANS;
  const { data: box } = useReadContract({
    address: ln,
    abi: loansAbi,
    functionName: "boxOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: !!ln && !!address && props.kind === "vault" },
  });
  const { data: capEndsAt } = useReadContract({
    address: ln,
    abi: loansAbi,
    functionName: "capEndsAt",
    chainId: appChain.id,
    query: { enabled: !!ln, staleTime: 3_600_000 },
  });

  if (!ln) return null;

  let principal: bigint | undefined;
  try {
    principal = borrow ? parseEther(borrow) : undefined;
  } catch {
    principal = undefined;
  }
  const rate = Number(interest);
  const repayment = principal && rate >= 0 && Number.isFinite(rate) ? principal + (principal * BigInt(Math.round(rate * 100))) / 10_000n : undefined;
  const { apr } = principal && repayment ? loanRates(principal, repayment, dur * 86_400) : { apr: 0 };
  const capped = capEndsAt !== undefined && Date.now() / 1000 < Number(capEndsAt);
  const overCap = capped && !!principal && principal > LOAN_CAP_WEI;
  const ltv = principal && props.worth ? 100 - (discountPct(principal, props.worth) ?? 0) : undefined;
  const inBox = props.kind === "vault" && !!box && props.owner?.toLowerCase() === box.toLowerCase();
  const steps = props.kind === "vault" ? (inBox ? 1 : 2) : props.approved ? 1 : 2;

  const submit = async () => {
    if (props.kind === "vault" && !inBox) {
      const ok = await tx.run(() =>
        writeContractAsync({ address: props.collection, abi: vaultAbi, functionName: "transferLock", args: [props.assetId, box!], chainId: appChain.id }),
      );
      if (!ok) return;
    }
    if (props.kind === "sablier" && !props.approved) {
      const ok = await tx.run(() =>
        writeContractAsync({ address: props.collection, abi: sablierAbi, functionName: "approve", args: [ln, props.assetId], chainId: appChain.id }),
      );
      if (!ok) return;
      props.onApproved?.();
    }
    await tx.run(
      () =>
        writeContractAsync({
          address: ln,
          abi: loansAbi,
          functionName: "request",
          args: [props.collection, props.assetId, principal!, repayment!, BigInt(dur * 86_400)],
          chainId: appChain.id,
        }),
      () => {
        window.location.hash = "#/market/loans";
      },
    );
  };
  const rescue = () =>
    tx.run(() =>
      writeContractAsync({ address: ln, abi: loansAbi, functionName: "rescueFromBox", args: [props.assetId], chainId: appChain.id }),
    );

  const quick = (pctOfWorth: number) => {
    if (!props.worth) return;
    let v = (props.worth * BigInt(pctOfWorth)) / 100n;
    if (capped && v > LOAN_CAP_WEI) v = LOAN_CAP_WEI;
    setBorrow(Number(formatEther(v)).toPrecision(4).replace(/\.?0+$/, ""));
  };

  return (
    <section className="panel">
      <div>
        <h2 style={{ margin: 0, fontSize: 20 }}>Borrow ETH against this</h2>
        <p className="hint" style={{ margin: "4px 0 0" }}>
          Your position is held as collateral and you get the ETH as soon as a lender funds the request. Repay before
          the deadline to get it back; if you don't, the lender keeps it.
          {props.kind === "vault" && props.earnsEth !== false && " For coins that pay ETH rewards, the rewards pay the loan down automatically."}
        </p>
      </div>

      <label className="field">
        <span className="flabel">Borrow (ETH)</span>
        <input className="input" value={borrow} onChange={(e) => setBorrow(e.target.value)} placeholder="0.1" inputMode="decimal" />
        {props.worth ? (
          <div className="chips">
            {[20, 30, 50].map((x) => (
              <button key={x} type="button" onClick={() => quick(x)}>
                {x}% of value
              </button>
            ))}
          </div>
        ) : null}
        <span className="hint">
          {props.worth ? `Collateral worth ≈ ${eth(props.worth)}` : "No market price for this coin"}
          {ltv !== undefined ? ` · you'd borrow ${pctText(ltv)} of it` : ""}
          {capped ? " · max 1 ETH per loan for now" : ""}
        </span>
      </label>

      <div className="row" style={{ gap: 12, alignItems: "end", flexWrap: "wrap" }}>
        <label className="field" style={{ flex: "1 1 140px" }}>
          <span className="flabel">Interest you'll pay (%)</span>
          <input className="input" value={interest} onChange={(e) => setInterest(e.target.value)} inputMode="decimal" />
        </label>
        <div className="field" style={{ flex: "2 1 220px" }}>
          <span className="flabel">Length</span>
          <div className="chips">
            {DURATIONS.map((d) => (
              <button key={d} type="button" className={dur === d ? "on" : ""} onClick={() => setDur(d)}>
                {d}d
              </button>
            ))}
          </div>
        </div>
      </div>

      {principal && repayment ? (
        <p className="note" style={{ margin: 0 }}>
          You get <b>{eth(principal)}</b> and repay <b>{eth(repayment)}</b> within {dur} days ({pctText(apr)} APR).
        </p>
      ) : null}
      {overCap && <p className="error" style={{ margin: 0 }}>Loans are capped at 1 ETH for the first 90 days.</p>}

      <WalletGate>
        <button
          className="btn btn-primary btn-lg full"
          disabled={tx.busy || !principal || !repayment || overCap || dur < LOAN_DAYS.min || (props.kind === "vault" && !box)}
          onClick={submit}
        >
          {steps === 2 ? "Request loan (2 transactions)" : "Request loan"}
        </button>
        {inBox && (
          <button className="btn full" disabled={tx.busy} onClick={rescue}>
            Take the lock back to my wallet
          </button>
        )}
      </WalletGate>
      <TxStatus state={tx.state} />
    </section>
  );
}
