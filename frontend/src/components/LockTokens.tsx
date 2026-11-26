import { useState } from "react";
import { formatUnits, isAddress, parseUnits, zeroAddress, type Address } from "viem";
import { useAccount, useReadContracts, useWriteContract } from "wagmi";
import { vaultAbi } from "../abis";
import { clankerFactoryAbi, dividendAbi, tokenAbi } from "../extAbis";
import { CLANKER_V5, VAULT } from "../contracts";
import { appChain } from "../chain";
import { compactTokens } from "../lib/format";
import { dateText } from "../lib/locks";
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
const WETH = "0x4200000000000000000000000000000000000006";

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
  else if (token && info && !isV5) problems.push("Not a Clanker v5 token. The vault only takes Clanker v5 tokens (they pay holder dividends).");
  else if (excluded) problems.push("Clanker has excluded the vault from this token's dividends.");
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
      () => {
        window.location.hash = "#/vault";
      },
    );

  const pctBtn = (p: number) => setAmountText(formatUnits((balance * BigInt(p)) / 100n, decimals));

  return (
    <div className="page">
      {!VAULT && <NotLiveBanner />}
      <div className="eyebrow">Lock · Vest</div>
      <h2 style={{ fontSize: "clamp(40px, 6vw, 64px)" }}>
        Lock tokens. <em className="gold">Keep earning.</em>
      </h2>
      <p className="muted" style={{ maxWidth: 620, fontSize: 17 }}>
        Lock any Clanker v5 token you hold. The vault keeps receiving the token's holder dividends, and your share
        is yours to claim at any time.
      </p>

      <div className="two-col mt">
        <div className="card form">
          <label className="field">
            <span className="label">Token address</span>
            <input className="input mono" value={tokenText} onChange={(e) => setTokenText(e.target.value)} placeholder="0x…cccc" spellCheck={false} />
          </label>

          {token && isV5 && (
            <div className="row">
              <Avatar image={image} symbol={symbol ?? "?"} size={48} />
              <div style={{ minWidth: 0 }}>
                <div className="range-value ellipsis">${symbol ?? "…"}</div>
                <div className="small muted ellipsis">
                  {name} · you hold {compactTokens(balance)}
                </div>
              </div>
            </div>
          )}

          <label className="field">
            <div className="spread">
              <span className="label">Amount</span>
              <span className="hint">Balance {compactTokens(balance)}</span>
            </div>
            <input className="input input-lg" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} placeholder="0" />
            <div className="chips">
              {[25, 50, 75, 100].map((p) => (
                <button key={p} type="button" className="chip" onClick={() => pctBtn(p)} disabled={balance === 0n}>
                  {p === 100 ? "Max" : `${p}%`}
                </button>
              ))}
            </div>
          </label>

          <div className="field">
            <span className="label">Mode</span>
            <div className="seg wide">
              <button type="button" className={!vesting ? "on" : ""} onClick={() => setVesting(false)}>
                Lock: all at the end
              </button>
              <button type="button" className={vesting ? "on" : ""} onClick={() => setVesting(true)}>
                Vest: unlock daily
              </button>
            </div>
          </div>

          <div className="field">
            <span className="label">Duration</span>
            <div className="chips">
              {DURATIONS.map((d) => (
                <button key={d.days} type="button" className={`chip${days === d.days ? " on" : ""}`} onClick={() => setDays(d.days)}>
                  {d.label}
                </button>
              ))}
            </div>
            <span className="hint">
              {vesting ? "Unlocks steadily until" : "Unlocks in full on"} {dateText(end)}.
            </span>
          </div>
        </div>

        <aside className="grid sticky">
          <div className="card edge">
            <h3>Review</h3>
            <dl className="kv mt">
              <div>
                <dt>Locking</dt>
                <dd>
                  {compactTokens(amount)} {symbol ? `$${symbol}` : ""}
                </dd>
              </div>
              <div>
                <dt>Schedule</dt>
                <dd>{vesting ? "Linear vest" : "Cliff lock"}</dd>
              </div>
              <div>
                <dt>Unlocks</dt>
                <dd>{dateText(end)}</dd>
              </div>
              <div>
                <dt>Dividends</dt>
                <dd className="mint">Claimable any time</dd>
              </div>
              {minHolding !== undefined && (
                <div>
                  <dt>Token's dividend minimum</dt>
                  <dd>{compactTokens(minHolding)} (pooled across the vault)</dd>
                </div>
              )}
            </dl>
            <div className="grid mt">
              {problems.map((p) => (
                <p key={p} className="error">
                  {p}
                </p>
              ))}
              {isV5 && !ethPaired && <p className="note">This token pays dividends in its pair token, not ETH.</p>}
              <p className="hint">Locked tokens can't come out early. Not even by us: the vault has no admin.</p>
              <WalletGate>
                {needsApproval ? (
                  <button className="btn btn-primary btn-lg full" disabled={!VAULT || tx.busy || problems.length > 0} onClick={approve}>
                    Approve ${symbol ?? "token"}
                  </button>
                ) : (
                  <button
                    className="btn btn-primary btn-lg full"
                    disabled={!VAULT || tx.busy || problems.length > 0 || amount === 0n || !isV5}
                    onClick={lock}
                  >
                    {vesting ? "Vest" : "Lock"} tokens
                  </button>
                )}
              </WalletGate>
              <TxStatus state={tx.state} />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
