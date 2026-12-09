import { useMemo, useState } from "react";
import { formatUnits, isAddress, parseUnits, zeroAddress, type Address } from "viem";
import { useAccount, useReadContracts, useWriteContract } from "wagmi";
import { bankrVaultAbi } from "../abis";
import { tokenAbi } from "../extAbis";
import { BANKR_LOANS, BANKR_MARKET, BANKR_SET, BANKR_VAULT } from "../contracts";
import { addressUrl, appChain, explorerName } from "../chain";
import { compactTokens, compactUnits, eth, shortAddress } from "../lib/format";
import {
  KIND,
  bankrHref,
  bankrLockIdsFromReceipt,
  useAssetSymbols,
  useBankrLockCount,
  useBankrLocks,
  useOwnedBankrLockIds,
  type BankrLockView,
} from "../lib/bankr";
import { dateText, progress, timeLeft } from "../lib/locks";
import { usePrices, worthWei } from "../lib/prices";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { WETH } from "../chain";
import { Avatar } from "./Avatar";
import { SellLockPanel } from "./Sell";
import { BorrowPanel } from "./Loans";

const DURATIONS = [
  { days: 7, label: "1 week" },
  { days: 30, label: "1 month" },
  { days: 90, label: "3 months" },
  { days: 180, label: "6 months" },
  { days: 365, label: "1 year" },
];

/** #/bankr: lock a Bankr coin, and the connected wallet's Bankr locks. */
export function BankrPage() {
  const { address } = useAccount();
  const ids = useOwnedBankrLockIds(address);
  const { locks, isLoading } = useBankrLocks(ids);
  const count = useBankrLockCount();

  if (!BANKR_VAULT)
    return (
      <div className="page">
        <div className="empty">
          <h3>Bankr coins are on Base</h3>
          <p>Switch to Base to lock Bankr coins.</p>
        </div>
      </div>
    );

  return (
    <div className="page">
      <div className="page-h">
        <h1>Lock a Bankr coin</h1>
        <p>
          Coins launched on the <b>Bankr Hook</b> pay their holders in ETH, BNKR and the coin itself. Lock them here
          and they keep earning: the vault claims the rewards and splits them over the locked supply.{" "}
          <b>bankrbot</b> coins (Doppler) can be locked too, but they don't pay holders anything.
        </p>
        {count !== undefined && count > 0n && <span className="hint">{count.toString()} Bankr locks so far</span>}
      </div>

      <LockForm />

      <section className="vp-manage">
        <h2>Your Bankr locks</h2>
        {!address ? (
          <p className="hint">Connect a wallet to see your locks.</p>
        ) : isLoading ? (
          <p className="hint">Loading…</p>
        ) : locks.length === 0 ? (
          <p className="hint">No Bankr locks yet.</p>
        ) : (
          locks.map((l) => <BankrLockRow key={l.id.toString()} lock={l} />)
        )}
      </section>
      <p className="hint">
        Bankr Vault <a href={addressUrl(BANKR_VAULT)} target="_blank" rel="noreferrer" className="mono">{shortAddress(BANKR_VAULT)} ↗</a> has
        no owner and no fee: nobody can move locked tokens early. Selling and borrowing use its own market (
        {BANKR_MARKET ? shortAddress(BANKR_MARKET) : "—"}) and loans ({BANKR_LOANS ? shortAddress(BANKR_LOANS) : "—"}) contracts.
      </p>
    </div>
  );
}

function LockForm() {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [tokenText, setTokenText] = useState(() => new URLSearchParams(window.location.hash.split("?")[1]).get("token") ?? "");
  const [amountText, setAmountText] = useState("");
  const [days, setDays] = useState(30);
  const [vesting, setVesting] = useState(false);
  const token = isAddress(tokenText.trim()) ? (tokenText.trim() as Address) : undefined;

  const { data: info } = useReadContracts({
    allowFailure: true,
    contracts: token
      ? [
          { address: token, abi: tokenAbi, functionName: "symbol", chainId: appChain.id },
          { address: token, abi: tokenAbi, functionName: "name", chainId: appChain.id },
          { address: token, abi: tokenAbi, functionName: "decimals", chainId: appChain.id },
          { address: BANKR_VAULT!, abi: bankrVaultAbi, functionName: "kindOf", args: [token], chainId: appChain.id },
          { address: token, abi: tokenAbi, functionName: "balanceOf", args: [address ?? zeroAddress], chainId: appChain.id },
          { address: token, abi: tokenAbi, functionName: "allowance", args: [address ?? zeroAddress, BANKR_VAULT!], chainId: appChain.id },
        ]
      : [],
    query: { enabled: !!token && !!BANKR_VAULT },
  });
  const symbol = info?.[0]?.result as string | undefined;
  const name = info?.[1]?.result as string | undefined;
  const decimals = (info?.[2]?.result as number | undefined) ?? 18;
  const kind = info?.[3]?.result as number | undefined;
  const balance = (info?.[4]?.result as bigint | undefined) ?? 0n;
  const allowance = (info?.[5]?.result as bigint | undefined) ?? 0n;

  let amount = 0n;
  try {
    amount = amountText.trim() ? parseUnits(amountText.trim(), decimals) : 0n;
  } catch {
    amount = 0n;
  }
  const end = Math.floor(Date.now() / 1000) + days * 86_400;
  const ok = kind === KIND.Hook || kind === KIND.Doppler;

  const problems: string[] = [];
  if (tokenText && !token) problems.push("That isn't a token address.");
  else if (token && info && !ok)
    problems.push("Not a Bankr coin. This vault takes Bankr Hook coins and bankrbot (Doppler) coins. Clanker coins go in the main vault.");
  if (token && ok && amount > balance) problems.push("More than your balance.");
  const needsApproval = amount > 0n && allowance < amount;
  const sym = symbol ? `$${symbol}` : "";

  const approve = () =>
    tx.run(() =>
      writeContractAsync({ address: token!, abi: tokenAbi, functionName: "approve", args: [BANKR_VAULT!, amount], chainId: appChain.id }),
    );
  const lock = () =>
    tx.run(
      () =>
        writeContractAsync({
          address: BANKR_VAULT!,
          abi: bankrVaultAbi,
          functionName: "lock",
          args: [token!, amount, address!, BigInt(end), vesting],
          chainId: appChain.id,
        }),
      (_h, receipt) => {
        const [id] = bankrLockIdsFromReceipt(receipt);
        if (id !== undefined) window.location.hash = bankrHref(id);
        setAmountText("");
      },
    );

  return (
    <div className="two-col">
      <div className="panel">
        <label className="field">
          <span className="flabel">Bankr coin address</span>
          <input className="input mono" value={tokenText} onChange={(e) => setTokenText(e.target.value)} placeholder="0x…ba3 / 0x…ba5e" spellCheck={false} />
        </label>
        {token && ok && (
          <div className="tokpick">
            <Avatar symbol={symbol ?? "?"} size={44} />
            <div>
              <b>{sym || "…"}</b> <span className="muted">{name}</span>
              <div className="hint">
                {kind === KIND.Hook ? "Bankr Hook coin · keeps earning holder rewards while locked" : "bankrbot coin (Doppler) · pays no holder rewards"}
              </div>
            </div>
          </div>
        )}
        <div className="field">
          <div className="ftop">
            <label htmlFor="bankr-amount">Amount</label>
            <span>
              Balance <b>{compactTokens(balance)}</b>
            </span>
          </div>
          <div className="amount">
            <input id="bankr-amount" className="input" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} placeholder="0" />
            <span>{symbol ?? ""}</span>
          </div>
          <div className="chips">
            {[25, 50, 75, 100].map((p) => (
              <button key={p} type="button" disabled={balance === 0n} onClick={() => setAmountText(formatUnits((balance * BigInt(p)) / 100n, decimals))}>
                {p === 100 ? "Max" : `${p}%`}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="flabel">How long</span>
          <div className="chips">
            {DURATIONS.map((d) => (
              <button key={d.days} type="button" className={days === d.days ? "on" : ""} onClick={() => setDays(d.days)}>
                {d.label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="flabel">Unlock style</span>
          <div className="chips">
            <button type="button" className={!vesting ? "on" : ""} onClick={() => setVesting(false)}>
              All at the end
            </button>
            <button type="button" className={vesting ? "on" : ""} onClick={() => setVesting(true)}>
              Drip out (vest)
            </button>
          </div>
        </div>
      </div>

      <aside className="side">
        <div className="panel" style={{ gap: 14 }}>
          <span className="label">You're locking</span>
          <dl className="rows">
            <div>
              <dt>Amount</dt>
              <dd>
                {compactTokens(amount)} {sym}
              </dd>
            </div>
            <div>
              <dt>Unlocks</dt>
              <dd>
                {dateText(end)} {vesting ? "(gradually)" : ""}
              </dd>
            </div>
            <div>
              <dt>Rewards</dt>
              <dd className={kind === KIND.Doppler ? "" : "green"}>{kind === KIND.Doppler ? "None (bankrbot coin)" : "ETH · BNKR · coin, claim any time"}</dd>
            </div>
          </dl>
          {problems.map((p) => (
            <p key={p} className="error">
              {p}
            </p>
          ))}
          <WalletGate>
            {needsApproval ? (
              <button className="btn btn-primary btn-lg full" disabled={tx.busy || problems.length > 0 || !ok} onClick={approve}>
                Approve {sym || "coin"}
              </button>
            ) : (
              <button className="btn btn-primary btn-lg full" disabled={tx.busy || problems.length > 0 || amount === 0n || !ok} onClick={lock}>
                {vesting ? "Vest" : "Lock"} {sym || "coins"}
              </button>
            )}
          </WalletGate>
          <TxStatus state={tx.state} />
          <span className="hint">No early exits, not even by us: the vault has no admin. Locks can be extended.</span>
        </div>
      </aside>
    </div>
  );
}

/** Rewards per asset, e.g. "0.012 ETH · 1.2K BNKR · 3.4K $COIN". */
export function RewardList({ rewards, empty = "Nothing yet" }: { rewards: { asset: Address; amount: bigint }[]; empty?: string }) {
  const symbols = useAssetSymbols(rewards.map((r) => r.asset));
  if (rewards.length === 0) return <span className="hint">{empty}</span>;
  return (
    <span className="mono green" style={{ fontWeight: 700 }}>
      {rewards
        .map((r) => {
          const s = symbols.get(r.asset.toLowerCase());
          if (r.asset.toLowerCase() === WETH) return eth(r.amount);
          return `${compactUnits(r.amount, s?.decimals ?? 18)} ${s?.symbol ?? "…"}`;
        })
        .join(" · ")}
    </span>
  );
}

/** One Bankr lock with its rewards and, for its owner, Claim / Withdraw / Extend / Sell / Borrow. */
export function BankrLockRow({ lock }: { lock: BankrLockView }) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [panel, setPanel] = useState<"" | "extend" | "sell" | "borrow">("");
  const [extendDays, setExtendDays] = useState(30);
  const mine = address?.toLowerCase() === lock.owner.toLowerCase();
  const remaining = lock.amount - lock.released;
  const p = progress(lock);
  const unlocked = Date.now() / 1000 >= lock.end;
  const extendFrom = Math.max(lock.end, Math.floor(Date.now() / 1000));
  const { data: prices } = usePrices([lock.token]);
  const worth = worthWei(prices, lock.token, remaining, lock.decimals);

  const write = (functionName: "claimAll" | "release", onDone?: () => void) =>
    tx.run(
      () =>
        writeContractAsync({ address: BANKR_VAULT!, abi: bankrVaultAbi, functionName, args: [lock.id, address!], chainId: appChain.id }),
      onDone,
    );
  const extend = () =>
    tx.run(
      () =>
        writeContractAsync({
          address: BANKR_VAULT!,
          abi: bankrVaultAbi,
          functionName: "extend",
          args: [lock.id, BigInt(extendFrom + extendDays * 86_400)],
          chainId: appChain.id,
        }),
      () => setPanel(""),
    );

  return (
    <article className="vrow">
      <div className="vrow-main">
        <a href={bankrHref(lock.id)} aria-label={`Bankr lock #${lock.id}`}>
          <Avatar symbol={lock.symbol} size={56} />
        </a>
        <div>
          <h3>
            <a className="ellipsis vrow-link" href={bankrHref(lock.id)}>
              {lock.name || `$${lock.symbol}`}
            </a>
            <span className={`tag${lock.vesting ? " vest" : ""}`}>{lock.vesting ? "Vest" : "Lock"}</span>
          </h3>
          <span className="hint mono">
            B#{lock.id.toString()} · {compactUnits(remaining, lock.decimals)} ${lock.symbol} · {lock.kind === KIND.Hook ? "Bankr Hook" : "bankrbot"}
          </span>
        </div>
        <div className="hide-sm">
          <div className="bar" style={{ marginTop: 0 }}>
            <i style={{ width: `${(p * 100).toFixed(1)}%` }} />
          </div>
          <div className="lc-meta">
            <span>{unlocked ? "Fully unlocked" : timeLeft(lock.end)}</span>
            <span>ends {dateText(lock.end)}</span>
          </div>
        </div>
        <div className="vrow-rewards">
          <span className="hint">ready</span>
          <div>
            <RewardList rewards={lock.rewards} empty={lock.kind === KIND.Doppler ? "No rewards" : "Nothing yet"} />
          </div>
        </div>
        {mine && (
          <div className="acts">
            <button className="btn btn-claim btn-sm" disabled={tx.busy || lock.rewards.length === 0} onClick={() => write("claimAll")}>
              Claim all
            </button>
            {!lock.vesting && (
              <button className="btn btn-sm" disabled={tx.busy} onClick={() => setPanel(panel === "extend" ? "" : "extend")}>
                Extend
              </button>
            )}
            <button className="btn btn-sm" disabled={tx.busy || lock.releasable === 0n} onClick={() => write("release")}>
              Withdraw{lock.releasable > 0n ? ` ${compactUnits(lock.releasable, lock.decimals)}` : ""}
            </button>
            {remaining > 0n && BANKR_MARKET && (
              <button className="btn btn-sm" onClick={() => setPanel(panel === "sell" ? "" : "sell")}>
                Sell
              </button>
            )}
            {remaining > 0n && BANKR_LOANS && (
              <button className="btn btn-sm" onClick={() => setPanel(panel === "borrow" ? "" : "borrow")}>
                Borrow
              </button>
            )}
          </div>
        )}
      </div>
      {mine && panel === "extend" && (
        <div className="extend">
          <div className="chips">
            {[30, 60, 90, 180, 365].map((d) => (
              <button key={d} type="button" className={extendDays === d ? "on" : ""} onClick={() => setExtendDays(d)}>
                +{d}d
              </button>
            ))}
          </div>
          <button className="btn btn-primary btn-sm" disabled={tx.busy} onClick={extend}>
            Extend to {dateText(extendFrom + extendDays * 86_400)}
          </button>
        </div>
      )}
      {mine && panel === "sell" && BANKR_SET && <SellLockPanel lock={lock} set={BANKR_SET} />}
      {mine && panel === "borrow" && BANKR_SET && (
        <BorrowPanel kind="vault" collection={BANKR_VAULT!} loans={BANKR_LOANS} assetId={lock.id} worth={worth} owner={lock.owner} earnsEth={lock.native} />
      )}
      {mine && <TxStatus state={tx.state} />}
    </article>
  );
}

const ID_RE = /^\d{1,12}$/;

/** #/b/<id>: one Bankr lock's public page. */
export function BankrLockPage({ rawId }: { rawId: string }) {
  const id = useMemo(() => (ID_RE.test(rawId) ? BigInt(rawId) : undefined), [rawId]);
  const count = useBankrLockCount();
  const exists = id !== undefined && count !== undefined && id < count;
  const ids = useMemo(() => (exists ? [id!] : undefined), [exists, id]);
  const { locks } = useBankrLocks(ids);
  const lock = locks[0];

  if (!BANKR_VAULT || id === undefined || (count !== undefined && !exists))
    return (
      <div className="page">
        <a className="back" href="#/bankr">
          ← Bankr
        </a>
        <div className="empty">
          <h3>Bankr lock not found</h3>
          <p>Check the link.</p>
        </div>
      </div>
    );
  if (!lock)
    return (
      <div className="page">
        <div className="empty">
          <p>Loading Bankr lock #{rawId}…</p>
        </div>
      </div>
    );

  const owner = lock.owner.toLowerCase();
  const where =
    owner === BANKR_MARKET?.toLowerCase() ? "Listed for sale on the market." : owner === BANKR_LOANS?.toLowerCase() ? "Held as collateral for a loan." : undefined;

  return (
    <div className="page">
      <a className="back" href="#/bankr">
        ← Bankr
      </a>
      <section className="vp-head">
        <Avatar symbol={lock.symbol} size={96} />
        <div className="vp-title">
          <span className="vp-id mono">Bankr lock #{lock.id.toString()}</span>
          <h1 className="ellipsis">{lock.name || `$${lock.symbol}`}</h1>
          <span className="hint">
            {lock.kind === KIND.Hook ? "Bankr Hook coin: keeps earning holder rewards" : "bankrbot coin: no holder rewards"}
            {where ? ` · ${where}` : ""}
            {where ? (
              <>
                {" "}
                <a href={owner === BANKR_MARKET?.toLowerCase() ? "#/market" : "#/market/loans"}>See it →</a>
              </>
            ) : null}
          </span>
        </div>
      </section>
      <BankrLockRow lock={lock} />
      <section className="panel vp-kv">
        <div className="kv-row">
          <span className="hint">Owner</span>
          <a className="mono kv-val" href={addressUrl(lock.owner)} target="_blank" rel="noreferrer">
            {shortAddress(lock.owner)} ↗
          </a>
        </div>
        <div className="kv-row">
          <span className="hint">Coin</span>
          <a className="mono kv-val" href={addressUrl(lock.token)} target="_blank" rel="noreferrer">
            {shortAddress(lock.token)} · {explorerName} ↗
          </a>
        </div>
        <div className="kv-row">
          <span className="hint">Unlocks</span>
          <span className="kv-val">
            {dateText(lock.end)} ({lock.vesting ? "gradually from " + dateText(lock.start) : "all at once"})
          </span>
        </div>
      </section>
    </div>
  );
}
