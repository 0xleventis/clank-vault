import { useState } from "react";
import { formatUnits, isAddress, parseUnits, zeroAddress, type Address } from "viem";
import { useAccount, useReadContracts, useWriteContract } from "wagmi";
import { vaultAbi } from "../abis";
import { clankerFactoryAbi, dividendAbi, tokenAbi } from "../extAbis";
import { BANKR_VAULT, CLANKER_V5, VAULT } from "../contracts";
import { appChain, WETH } from "../chain";
import { compactTokens } from "../lib/format";
import { dateText, lockIdsFromReceipt, vaultHref } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { Avatar } from "./Avatar";
import { NotLiveBanner } from "./NotDeployed";

const DURATIONS = [
  { days: 7, label: "1 week" },
  { days: 30, label: "1 month" },
  { days: 60, label: "2 months" },
  { days: 90, label: "3 months" },
  { days: 180, label: "6 months" },
  { days: 365, label: "1 year" },
];

/** Unlocked share over time: a step at the end for a lock, a straight ramp for a vest. */
function Schedule({ vesting, end }: { vesting: boolean; end: number }) {
  const x0 = 8,
    x1 = 492,
    y0 = 92,
    y1 = 14;
  const line = vesting ? `M${x0} ${y0} L${x1} ${y1}` : `M${x0} ${y0} H${x1} V${y1}`;
  const area = vesting ? `M${x0} ${y0} L${x1} ${y1} V${y0} Z` : `M${x1 - 4} ${y1} H${x1} V${y0} H${x1 - 4} Z`;
  return (
    <svg className="sched" viewBox="0 0 500 120" role="img" aria-label={`${vesting ? "Unlocks steadily" : "Unlocks in full"} by ${dateText(end)}`}>
      <rect x="0" y="0" width="500" height="120" rx="12" fill="var(--bg)" />
      <line x1={x0} y1={y0} x2={x1} y2={y0} stroke="var(--line)" />
      <path d={area} fill="var(--blue-soft)" />
      <path d={line} fill="none" stroke="var(--blue)" strokeWidth="3" strokeLinejoin="round" />
      <text x={x0 + 6} y="112" fill="var(--muted)" fontSize="10" fontFamily="Inter, sans-serif">
        Today · 0% unlocked
      </text>
      <text x={x1 - 6} y="112" fill="var(--text)" fontSize="10" fontWeight="700" textAnchor="end" fontFamily="Inter, sans-serif">
        {dateText(end)} · 100%
      </text>
    </svg>
  );
}

export function LockTokens() {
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
          { address: token, abi: tokenAbi, functionName: "extraMetadata", args: ["image"], chainId: appChain.id },
          { address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "dividendOf", args: [token], chainId: appChain.id },
          { address: token, abi: tokenAbi, functionName: "balanceOf", args: [address ?? zeroAddress], chainId: appChain.id },
          { address: token, abi: tokenAbi, functionName: "allowance", args: [address ?? zeroAddress, VAULT ?? zeroAddress], chainId: appChain.id },
        ]
      : [],
    query: { enabled: !!token },
  });
  const symbol = info?.[0]?.result as string | undefined;
  const name = info?.[1]?.result as string | undefined;
  const decimals = (info?.[2]?.result as number | undefined) ?? 18;
  const image = info?.[3]?.result as string | undefined;
  const dividend = info?.[4]?.result as Address | undefined;
  const balance = (info?.[5]?.result as bigint | undefined) ?? 0n;
  const allowance = (info?.[6]?.result as bigint | undefined) ?? 0n;
  const isV5 = !!dividend && dividend !== zeroAddress;

  const { data: divInfo } = useReadContracts({
    allowFailure: true,
    contracts: isV5
      ? [
          { address: dividend!, abi: dividendAbi, functionName: "minimumDividendHolding", chainId: appChain.id },
          { address: dividend!, abi: dividendAbi, functionName: "excludedFromDividends", args: [VAULT ?? zeroAddress], chainId: appChain.id },
          { address: dividend!, abi: dividendAbi, functionName: "rewardToken", chainId: appChain.id },
        ]
      : [],
    query: { enabled: isV5 },
  });
  const minHolding = divInfo?.[0]?.result as bigint | undefined;
  const excluded = divInfo?.[1]?.result === true;
  const reward = divInfo?.[2]?.result as Address | undefined;
  const ethPaired = !reward || reward.toLowerCase() === WETH;

  let amount = 0n;
  try {
    amount = amountText.trim() ? parseUnits(amountText.trim(), decimals) : 0n;
  } catch {
    amount = 0n;
  }
  const end = Math.floor(Date.now() / 1000) + days * 86_400;

  const problems: string[] = [];
  if (tokenText && !token) problems.push("That isn't a token address.");
  else if (token && info && !isV5) problems.push("Not a Clanker v5 coin. The vault only takes Clanker v5 coins (they pay holder dividends).");
  else if (excluded) problems.push("Clanker has excluded the vault from this coin's dividends.");
  if (token && isV5 && amount > balance) problems.push("More than your balance.");

  const needsApproval = amount > 0n && allowance < amount;

  const approve = () =>
    tx.run(() =>
      writeContractAsync({ address: token!, abi: tokenAbi, functionName: "approve", args: [VAULT!, amount], chainId: appChain.id }),
    );
  const lock = () =>
    tx.run(
      () =>
        writeContractAsync({
          address: VAULT!,
          abi: vaultAbi,
          functionName: "lock",
          args: [token!, amount, address!, BigInt(end), vesting],
          chainId: appChain.id,
        }),
      (_hash, receipt) => {
        const [id] = lockIdsFromReceipt(receipt);
        window.location.hash = id !== undefined ? vaultHref(id) : "#/vault";
      },
    );

  const pctBtn = (p: number) => setAmountText(formatUnits((balance * BigInt(p)) / 100n, decimals));
  const sym = symbol ? `$${symbol}` : "";

  return (
    <div className="page">
      {!VAULT && <NotLiveBanner />}
      <div className="page-h">
        <h1>Lock a coin</h1>
        <p>Any Clanker v5 coin, 1 day and up. It starts earning its share of the vault's dividends right away.</p>
        {BANKR_VAULT && (
          <p className="hint" style={{ margin: 0 }}>
            Got a Bankr coin (bankrbot or Bankr Hook)? <a href={`#/bankr${token ? `?token=${token}` : ""}`}>Lock it on the Bankr page →</a>
          </p>
        )}
      </div>

      <div className="two-col">
        <div className="panel">
          <label className="field">
            <span className="flabel">Coin address</span>
            <input className="input mono" value={tokenText} onChange={(e) => setTokenText(e.target.value)} placeholder="0x…cccc" spellCheck={false} />
          </label>

          {token && isV5 && (
            <div className="tokpick">
              <Avatar image={image} symbol={symbol ?? "?"} size={44} />
              <div>
                <b>{sym || "…"}</b> <span className="muted">{name}</span>
                <div className="hint">You hold {compactTokens(balance)}</div>
              </div>
            </div>
          )}

          <div className="field">
            <div className="ftop">
              <label htmlFor="lock-amount">Amount</label>
              <span>
                Balance <b>{compactTokens(balance)}</b>
              </span>
            </div>
            <div className="amount">
              <input id="lock-amount" className="input" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} placeholder="0" />
              <span>{symbol ?? ""}</span>
            </div>
            <div className="chips">
              {[25, 50, 75, 100].map((p) => (
                <button key={p} type="button" onClick={() => pctBtn(p)} disabled={balance === 0n}>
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

          <Schedule vesting={vesting} end={end} />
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
                <dd>{dateText(end)}</dd>
              </div>
              <div>
                <dt>Style</dt>
                <dd>{vesting ? "Vest" : "Cliff"}</dd>
              </div>
              <div>
                <dt>Dividends</dt>
                <dd className="green">Claim any time</dd>
              </div>
              {minHolding !== undefined && (
                <div>
                  <dt>Coin's dividend minimum</dt>
                  <dd>{compactTokens(minHolding)}</dd>
                </div>
              )}
            </dl>
            {minHolding !== undefined && <span className="hint">The minimum applies to the whole vault, not each lock.</span>}
            {problems.map((p) => (
              <p key={p} className="error">
                {p}
              </p>
            ))}
            {isV5 && !ethPaired && <p className="note">This coin pays dividends in its pair token, not ETH.</p>}
            <WalletGate>
              {needsApproval ? (
                <button className="btn btn-primary btn-lg full" disabled={!VAULT || tx.busy || problems.length > 0} onClick={approve}>
                  Approve {sym || "coin"}
                </button>
              ) : (
                <button className="btn btn-primary btn-lg full" disabled={!VAULT || tx.busy || problems.length > 0 || amount === 0n || !isV5} onClick={lock}>
                  {vesting ? "Vest" : "Lock"} {sym || "coins"}
                </button>
              )}
            </WalletGate>
            <TxStatus state={tx.state} />
            <span className="hint">No early exits, not even by us: the vault has no admin. You can extend any time.</span>
          </div>
        </aside>
      </div>
    </div>
  );
}
