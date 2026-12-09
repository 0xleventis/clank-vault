import { useMemo, useState } from "react";
import { formatEther, parseEther, type Address } from "viem";
import { useAccount, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { marketAbi, vaultAbi } from "../abis";
import { sablierAbi, tokenAbi } from "../extAbis";
import { CLANK_SET, LOANS, MARKET, SABLIER, SABLIER_VERSIONS, type VaultSet } from "../contracts";
import { appChain, chainName } from "../chain";
import { compactUnits, eth } from "../lib/format";
import { discountPct, usePrices, worthWei } from "../lib/prices";
import { parseStreamRef, sablierUrl, sellerGets } from "../lib/market";
import { dateText, timeLeft, type LockView } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { Avatar } from "./Avatar";
import { BorrowPanel } from "./Loans";

const DISCOUNTS = [10, 25, 50, 75];

/** ETH price input with "x% below market" shortcuts and a live summary of what the seller receives. */
function PricePicker({ worth, value, onChange }: { worth: bigint | undefined; value: string; onChange: (v: string) => void }) {
  let price: bigint | undefined;
  try {
    price = value ? parseEther(value) : undefined;
  } catch {
    price = undefined;
  }
  const off = price ? discountPct(price, worth) : undefined;
  const fromDiscount = (pct: number) => {
    if (!worth) return;
    const p = (worth * BigInt(100 - pct)) / 100n;
    onChange(Number(formatEther(p)).toPrecision(4).replace(/\.?0+$/, ""));
  };

  return (
    <div className="field">
      <span className="flabel">Price in ETH</span>
      <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder="0.5" inputMode="decimal" />
      {worth ? (
        <>
          <div className="chips">
            {DISCOUNTS.map((d) => (
              <button key={d} type="button" onClick={() => fromDiscount(d)}>
                {d}% below market
              </button>
            ))}
          </div>
          <span className="hint">
            Worth ≈ {eth(worth)} at today's price
            {off !== undefined && price ? ` · your price is ${off >= 0 ? `${off.toFixed(0)}% below` : `${Math.abs(off).toFixed(0)}% above`} that` : ""}
          </span>
        </>
      ) : (
        <span className="hint">No market price found for this coin, so set the price yourself.</span>
      )}
      {price ? (
        <span className="hint">
          You receive <b className="green">{eth(sellerGets(price))}</b> after the 10% fee.
        </span>
      ) : null}
    </div>
  );
}

/**
 * Sell panel for a lock's owner (Clank Vault by default, or the Bankr set). Two transactions: move the lock to your
 * box, then list it.
 */
export function SellLockPanel({
  lock,
  set = CLANK_SET,
}: {
  lock: Pick<LockView, "id" | "token" | "amount" | "released" | "owner"> & { decimals?: number };
  set?: VaultSet;
}) {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [value, setValue] = useState("");
  const mk = set?.market;
  const vt = set?.vault;
  const { data: prices } = usePrices([lock.token]);
  const worth = worthWei(prices, lock.token, lock.amount - lock.released, lock.decimals ?? 18);
  const { data: box } = useReadContract({
    address: mk,
    abi: marketAbi,
    functionName: "boxOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: !!mk && !!address },
  });
  let price: bigint | undefined;
  try {
    price = value ? parseEther(value) : undefined;
  } catch {
    price = undefined;
  }

  if (!mk || !vt) return null;
  const inBox = !!box && lock.owner.toLowerCase() === box.toLowerCase();

  const list = async () => {
    if (!inBox) {
      // transferLock has the same signature on both vaults.
      const moved = await tx.run(() =>
        writeContractAsync({ address: vt, abi: vaultAbi, functionName: "transferLock", args: [lock.id, box!], chainId: appChain.id }),
      );
      if (!moved) return;
    }
    await tx.run(
      () =>
        writeContractAsync({
          address: mk,
          abi: marketAbi,
          functionName: "list",
          args: [vt, lock.id, price!],
          chainId: appChain.id,
        }),
      () => {
        window.location.hash = "#/market";
      },
    );
  };

  const rescue = () =>
    tx.run(() =>
      writeContractAsync({ address: mk, abi: marketAbi, functionName: "rescueFromBox", args: [lock.id], chainId: appChain.id }),
    );

  return (
    <section className="panel">
      <div>
        <h2 style={{ margin: 0, fontSize: 20 }}>Sell this lock</h2>
        <p className="hint" style={{ margin: "4px 0 0" }}>
          The buyer gets the lock as it is: same tokens, same unlock date, and its future{" "}
          {set?.key === "bankr" ? "holder rewards" : "ETH dividends"}. Everything it earned until it sells is paid to you. You can change the price or cancel any time before it sells.
        </p>
      </div>
      <PricePicker worth={worth} value={value} onChange={setValue} />
      {inBox && (
        <p className="hint" style={{ margin: 0 }}>
          This lock is waiting in your market box (step 1 of listing). Finish listing it, or take it back.
        </p>
      )}
      <WalletGate>
        <button className="btn btn-primary btn-lg full" disabled={tx.busy || !box || !price || price === 0n} onClick={list}>
          {inBox ? "List for sale" : "List for sale (2 transactions)"}
        </button>
        {inBox && (
          <button className="btn full" disabled={tx.busy} onClick={rescue}>
            Take it back to my wallet
          </button>
        )}
      </WalletGate>
      <TxStatus state={tx.state} />
    </section>
  );
}

/** #/market/sell: list a Sablier stream NFT. */
export function SellStream() {
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [ref, setRef] = useState("");
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<"sell" | "borrow">("sell");
  const parsed = useMemo(() => parseStreamRef(ref), [ref]);
  const sab = SABLIER.find((s) => s.alias === parsed?.alias);
  const id = parsed?.id;
  const col = sab?.address;

  const fn = (functionName: string, args: readonly unknown[] = [id]) =>
    ({ address: col!, abi: sablierAbi, functionName, args, chainId: appChain.id }) as never;
  const { data: r, refetch } = useReadContracts({
    allowFailure: true,
    contracts: [
      fn("isStream"),
      fn("ownerOf"),
      fn("isCancelable"),
      fn("isTransferable"),
      fn("isDepleted"),
      fn("getDepositedAmount"),
      fn("getWithdrawnAmount"),
      fn("getRefundedAmount"),
      fn("getUnderlyingToken"),
      fn("getEndTime"),
      fn("getApproved"),
      fn("isApprovedForAll", [address, MARKET]),
      fn("isApprovedForAll", [address, LOANS]),
    ],
    query: { enabled: !!col && id !== undefined },
  });
  const v = <T,>(i: number) => r?.[i]?.result as T | undefined;
  const exists = v<boolean>(0) === true;
  const owner = v<Address>(1);
  const token = v<Address>(8);
  const amount = (v<bigint>(5) ?? 0n) - (v<bigint>(6) ?? 0n) - (v<bigint>(7) ?? 0n);
  const end = Number(v<number>(9) ?? 0);
  const approved = v<Address>(10)?.toLowerCase() === MARKET?.toLowerCase() || v<boolean>(11) === true;
  const loansApproved = v<Address>(10)?.toLowerCase() === LOANS?.toLowerCase() || v<boolean>(12) === true;

  const { data: meta } = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: token!, abi: tokenAbi, functionName: "symbol", chainId: appChain.id },
      { address: token!, abi: tokenAbi, functionName: "name", chainId: appChain.id },
      { address: token!, abi: tokenAbi, functionName: "decimals", chainId: appChain.id },
      { address: token!, abi: tokenAbi, functionName: "extraMetadata", args: ["image"], chainId: appChain.id },
    ],
    query: { enabled: !!token },
  });
  const symbol = (meta?.[0]?.result as string | undefined) ?? "…";
  const name = (meta?.[1]?.result as string | undefined) ?? "";
  const decimals = Number((meta?.[2]?.result as number | undefined) ?? 18);
  const image = (meta?.[3]?.result as string | undefined) ?? "";
  const { data: prices } = usePrices(token ? [token] : []);
  const worth = token ? worthWei(prices, token, amount, decimals) : undefined;

  const problems: string[] = [];
  if (ref && !parsed) problems.push(`Paste a Sablier stream link (like app.sablier.com/vesting/stream/LK3-${appChain.id}-1378) or a stream id.`);
  if (parsed && !sab) problems.push(`That Sablier version isn't supported. Supported: Lockup ${SABLIER_VERSIONS} on ${chainName}.`);
  if (r && !exists) problems.push("No stream with that id.");
  if (exists) {
    if (v<boolean>(2)) problems.push("This stream can still be cancelled by its sender, so it can't be sold: the buyer could lose the tokens.");
    if (v<boolean>(3) === false) problems.push("This stream is non-transferable.");
    if (v<boolean>(4) || amount <= 0n) problems.push("This stream has no tokens left.");
    if (address && owner && owner.toLowerCase() !== address.toLowerCase()) problems.push("You don't hold this stream.");
  }
  let price: bigint | undefined;
  try {
    price = value ? parseEther(value) : undefined;
  } catch {
    price = undefined;
  }

  const list = async () => {
    if (!approved) {
      const ok = await tx.run(() =>
        writeContractAsync({ address: col!, abi: sablierAbi, functionName: "approve", args: [MARKET!, id!], chainId: appChain.id }),
      );
      if (!ok) return;
      await refetch();
    }
    await tx.run(
      () =>
        writeContractAsync({ address: MARKET!, abi: marketAbi, functionName: "list", args: [col!, id!, price!], chainId: appChain.id }),
      () => {
        window.location.hash = "#/market";
      },
    );
  };

  return (
    <div className="page">
      <a className="back" href="#/market">
        ← Market
      </a>
      <div className="page-h">
        <h1>Use a Sablier stream</h1>
        <p>
          Sell a Sablier Lockup stream you hold for ETH, or borrow ETH against it. Only streams that can't be
          cancelled are accepted, so a buyer or lender can't lose the tokens.
        </p>
      </div>

      <div className="filters" role="tablist" aria-label="Sell or borrow">
        <button type="button" role="tab" className={mode === "sell" ? "on" : ""} aria-selected={mode === "sell"} onClick={() => setMode("sell")}>
          Sell it
        </button>
        <button type="button" role="tab" className={mode === "borrow" ? "on" : ""} aria-selected={mode === "borrow"} onClick={() => setMode("borrow")}>
          Borrow against it
        </button>
      </div>

      {!(mode === "sell" ? MARKET : LOANS) ? (
        <div className="empty">
          <h3>Opening soon</h3>
          <p>{mode === "sell" ? "The market" : "The loans"} contract isn't deployed yet.</p>
        </div>
      ) : (
        <section className="panel">
          <label className="field">
            <span className="flabel">Stream link or id</span>
            <input className="input" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={`https://app.sablier.com/vesting/stream/LK3-${appChain.id}-1378`} />
          </label>

          {exists && token && (
            <div className="mk-top" style={{ padding: 0 }}>
              <Avatar image={image} symbol={symbol} size={56} />
              <div className="mk-title">
                <h3 className="ellipsis">{name || `$${symbol}`}</h3>
                <span className="tk">
                  {compactUnits(amount, decimals)} ${symbol} · {end <= Date.now() / 1000 ? "unlocked" : `${timeLeft(end)} · ends ${dateText(end)}`}
                </span>
              </div>
              <a className="btn btn-sm btn-ghost" href={sablierUrl(sab!.alias, id!)} target="_blank" rel="noreferrer">
                Sablier ↗
              </a>
            </div>
          )}

          {problems.map((p) => (
            <p key={p} className="error" style={{ margin: 0 }}>
              {p}
            </p>
          ))}

          {exists && problems.length === 0 && mode === "borrow" && (
            <BorrowPanel kind="sablier" collection={col!} assetId={id!} worth={worth} approved={loansApproved} onApproved={() => refetch()} />
          )}

          {exists && problems.length === 0 && mode === "sell" && (
            <>
              <PricePicker worth={worth} value={value} onChange={setValue} />
              <WalletGate>
                <button className="btn btn-primary btn-lg full" disabled={tx.busy || !price || price === 0n} onClick={list}>
                  {approved ? "List for sale" : "Approve and list (2 transactions)"}
                </button>
              </WalletGate>
              <TxStatus state={tx.state} />
            </>
          )}
        </section>
      )}
    </div>
  );
}
