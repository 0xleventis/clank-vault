import { useMemo, useState } from "react";
import { formatUnits, getAddress, isAddress, zeroAddress, type Address } from "viem";
import { usePublicClient, useReadContracts } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { clankerFactoryAbi, dividendAbi, tokenAbi } from "../extAbis";
import { CLANKER_V5, VAULT } from "../contracts";
import { addressUrl, appChain } from "../chain";
import { useCopy } from "../lib/copy";
import { compactTokens, shortAddress } from "../lib/format";
import { Avatar } from "./Avatar";

const WETH = "0x4200000000000000000000000000000000000006";
const MAX_HOLDERS = 8;

type Status = "stuck" | "claimable" | "collects" | "vault" | "excluded" | "redirected" | "idle";
const STATUS: Record<Status, { label: string; text: string }> = {
  stuck: {
    label: "Stuck",
    text: "Built up under a contract. Unless this contract can claim from Clanker itself, nobody can collect it.",
  },
  claimable: { label: "Unclaimed", text: "A regular wallet. Its owner can still claim this." },
  collects: { label: "Collecting", text: "This contract has collected its dividends, so it can claim from Clanker." },
  vault: { label: "Clank Vault", text: "Clank Vault collects this and pays it to its lockers." },
  excluded: { label: "Excluded", text: "Clanker has excluded this address from dividends, so it earns nothing." },
  redirected: { label: "Redirected", text: "Clanker sends this address's dividends to another address." },
  idle: { label: "Not earning", text: "Nothing has built up here yet: it may hold less than the dividend minimum." },
};

/** Reads the shareable query in the hash: #/stuck?token=0x…&h=0x…,0x… */
function initial() {
  const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  return { token: q.get("token") ?? "", holders: (q.get("h") ?? "").split(",").filter(Boolean).join("\n") };
}

function parseHolders(text: string) {
  const parts = text.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean);
  const good: Address[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    if (isAddress(p, { strict: false })) {
      const a = getAddress(p);
      if (!good.includes(a)) good.push(a);
    } else bad.push(p);
  }
  return { good: good.slice(0, MAX_HOLDERS), bad, tooMany: good.length > MAX_HOLDERS };
}

/** #/stuck: how much of a coin's holder dividends sit uncollected under the addresses you name. */
export function StuckChecker() {
  const start = useMemo(initial, []);
  const [tokenText, setTokenText] = useState(start.token);
  const [holdersText, setHoldersText] = useState(start.holders);
  const [query, setQuery] = useState(() => {
    const h = parseHolders(start.holders);
    return isAddress(start.token, { strict: false }) && h.good.length ? { token: getAddress(start.token), holders: h.good } : undefined;
  });

  const parsed = parseHolders(holdersText);
  const tokenOk = isAddress(tokenText.trim(), { strict: false });
  const problems: string[] = [];
  if (tokenText.trim() && !tokenOk) problems.push("The coin address isn't a valid address.");
  if (parsed.bad.length) problems.push(`Not an address: ${parsed.bad.slice(0, 2).join(", ")}${parsed.bad.length > 2 ? "…" : ""}`);
  if (parsed.tooMany) problems.push(`Only the first ${MAX_HOLDERS} addresses are checked.`);

  function check(e: React.FormEvent) {
    e.preventDefault();
    if (!tokenOk || parsed.good.length === 0) return;
    const token = getAddress(tokenText.trim());
    setQuery({ token, holders: parsed.good });
    window.history.replaceState(null, "", `#/stuck?token=${token}&h=${parsed.good.join(",")}`);
  }

  return (
    <div className="page">
      <div className="page-h">
        <h1>
          Stuck <span className="hl">ETH</span> checker
        </h1>
        <p>
          Clanker v5 pays holder dividends to whatever address holds the coins. When supply sits in another locker, that
          locker is the holder, and only it can claim. See how much has built up there.
        </p>
      </div>

      <form className="panel" onSubmit={check}>
        <div className="sk-form">
          <label className="field">
            <span className="flabel">Coin address</span>
            <input className="input mono" value={tokenText} onChange={(e) => setTokenText(e.target.value)} placeholder="0x…cccc" spellCheck={false} />
          </label>
          <label className="field">
            <span className="flabel">Locker or holder addresses</span>
            <textarea
              className="input mono"
              rows={3}
              value={holdersText}
              onChange={(e) => setHoldersText(e.target.value)}
              placeholder={"0x… one per line (up to 8)"}
              spellCheck={false}
            />
          </label>
        </div>
        <div className="sk-foot">
          <span className="hint">
            Don't know the locker's address? Open the coin's holders list on Basescan: lockers show up as contracts.
            {tokenOk && (
              <>
                {" "}
                <a className="linkish" href={`https://basescan.org/token/${getAddress(tokenText.trim())}#balances`} target="_blank" rel="noreferrer">
                  Open holders ↗
                </a>
              </>
            )}
          </span>
          <button className="btn btn-primary btn-lg" type="submit" disabled={!tokenOk || parsed.good.length === 0}>
            Check
          </button>
        </div>
        {problems.map((p) => (
          <p key={p} className="note">
            {p}
          </p>
        ))}
      </form>

      {query ? (
        <Results key={`${query.token}-${query.holders.join()}`} token={query.token} holders={query.holders} />
      ) : (
        <div className="empty">
          <h3>Paste a coin and a locker</h3>
          <p>The check reads Clanker's public dividend contract. No wallet needed, nothing is sent.</p>
        </div>
      )}
    </div>
  );
}

function Results({ token, holders }: { token: Address; holders: Address[] }) {
  const client = usePublicClient({ chainId: appChain.id });
  const share = useCopy();

  const { data: coin, isLoading: coinLoading } = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "dividendOf", args: [token], chainId: appChain.id },
      { address: token, abi: tokenAbi, functionName: "symbol", chainId: appChain.id },
      { address: token, abi: tokenAbi, functionName: "name", chainId: appChain.id },
      { address: token, abi: tokenAbi, functionName: "extraMetadata", args: ["image"], chainId: appChain.id },
      { address: token, abi: tokenAbi, functionName: "totalSupply", chainId: appChain.id },
    ],
  });
  const dividend = coin?.[0]?.result as Address | undefined;
  const isV5 = !!dividend && dividend !== zeroAddress;
  const symbol = (coin?.[1]?.result as string | undefined) ?? "…";
  const name = (coin?.[2]?.result as string | undefined) ?? "";
  const image = coin?.[3]?.result as string | undefined;
  const supply = coin?.[4]?.result as bigint | undefined;

  const { data: div } = useReadContracts({
    allowFailure: true,
    contracts: isV5
      ? [
          { address: dividend!, abi: dividendAbi, functionName: "rewardToken", chainId: appChain.id },
          { address: dividend!, abi: dividendAbi, functionName: "minimumDividendHolding", chainId: appChain.id },
        ]
      : [],
    query: { enabled: isV5 },
  });
  const reward = div?.[0]?.result as Address | undefined;
  const minHolding = div?.[1]?.result as bigint | undefined;
  const rewardIsEth = !reward || reward.toLowerCase() === WETH;

  const { data: rewardInfo } = useReadContracts({
    allowFailure: true,
    contracts:
      reward && !rewardIsEth
        ? [
            { address: reward, abi: tokenAbi, functionName: "symbol", chainId: appChain.id },
            { address: reward, abi: tokenAbi, functionName: "decimals", chainId: appChain.id },
          ]
        : [],
    query: { enabled: !!reward && !rewardIsEth },
  });
  const unit = rewardIsEth ? "ETH" : ((rewardInfo?.[0]?.result as string | undefined) ?? "…");
  const decimals = rewardIsEth ? 18 : ((rewardInfo?.[1]?.result as number | undefined) ?? 18);
  const fmt = (raw: bigint) => {
    const n = Number(formatUnits(raw, decimals));
    if (n === 0) return `0 ${unit}`;
    if (n < 0.0001) return `<0.0001 ${unit}`;
    return `${n.toLocaleString(undefined, { maximumSignificantDigits: 4 })} ${unit}`;
  };

  const { data: rows, isLoading: rowsLoading } = useReadContracts({
    allowFailure: true,
    contracts: isV5
      ? holders.flatMap((h) => [
          { address: token, abi: tokenAbi, functionName: "balanceOf", args: [h], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "accumulativeDividendOf", args: [h], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "withdrawnDividends", args: [h], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "withdrawableDividendOf", args: [h], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "excludedFromDividends", args: [h], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "receiverOf", args: [h], chainId: appChain.id } as const,
        ])
      : [],
    query: { enabled: isV5 },
  });

  const { data: codes } = useQuery({
    queryKey: ["bytecode", appChain.id, holders],
    queryFn: () => Promise.all(holders.map((h) => client!.getCode({ address: h }).then((c) => !!c && c !== "0x"))),
    enabled: !!client,
    staleTime: 600_000,
  });

  const list = useMemo(() => {
    if (!rows) return [];
    return holders.map((h, i) => {
      const r = (k: number) => rows[i * 6 + k]?.result;
      const balance = (r(0) as bigint | undefined) ?? 0n;
      const earned = (r(1) as bigint | undefined) ?? 0n;
      const collected = (r(2) as bigint | undefined) ?? 0n;
      const open = (r(3) as bigint | undefined) ?? 0n;
      const excluded = r(4) === true;
      const receiver = r(5) as Address | undefined;
      const isContract = codes?.[i];
      const redirected = !!receiver && receiver !== zeroAddress && receiver.toLowerCase() !== h.toLowerCase();
      let status: Status;
      if (VAULT && h.toLowerCase() === VAULT.toLowerCase()) status = "vault";
      else if (excluded) status = "excluded";
      else if (redirected) status = "redirected";
      else if (earned === 0n) status = "idle";
      else if (isContract && open > 0n) status = collected > 0n ? "collects" : "stuck";
      else if (isContract) status = "collects";
      else status = open > 0n ? "claimable" : "collects";
      return { h, balance, earned, collected, open, receiver, isContract, status };
    });
  }, [rows, codes, holders]);

  const stuck = list.filter((x) => x.status === "stuck").reduce((s, x) => s + x.open, 0n);
  const uncollected = list.reduce((s, x) => s + x.open, 0n);
  const earnedAll = list.reduce((s, x) => s + x.earned, 0n);

  if (coinLoading) return <div className="empty"><p>Reading the coin…</p></div>;
  if (coin?.[0]?.status !== "success")
    return (
      <div className="empty">
        <h3>Couldn't reach Base</h3>
        <p>The check couldn't read Clanker's contracts just now. Check your connection and try again.</p>
      </div>
    );
  if (!isV5)
    return (
      <div className="empty">
        <h3>Not a Clanker v5 coin</h3>
        <p>Clanker has no dividend contract for {shortAddress(token)}. Only Clanker v5 coins pay holder dividends.</p>
      </div>
    );

  const shareText = stuck > 0n
    ? `${fmt(stuck)} of $${symbol} holder dividends are stuck in a locker nobody can claim from. Check yours:`
    : `Check how much of your coin's holder dividends are stuck in a locker:`;
  const link = window.location.href;

  return (
    <>
      <section className="sk-coin">
        <Avatar image={image} symbol={symbol} size={72} />
        <div style={{ minWidth: 0 }}>
          <h2 className="ellipsis">{name || `$${symbol}`}</h2>
          <span className="hint mono">
            ${symbol} · paid in {unit}
            {minHolding !== undefined && ` · minimum to earn ${compactTokens(minHolding)}`}
          </span>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => share.copy(link)}>
            {share.copied ? "Link copied ✓" : "Copy link"}
          </button>
          <a className="btn btn-sm" href={`https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(link)}`} target="_blank" rel="noreferrer">
            Share on X
          </a>
        </div>
      </section>

      <div className="tiles">
        <div>
          <span>Stuck in contracts</span>
          <b>{rowsLoading ? "…" : fmt(stuck)}</b>
        </div>
        <div>
          <span>Uncollected in total</span>
          <b>{rowsLoading ? "…" : fmt(uncollected)}</b>
        </div>
        <div>
          <span>Earned by these addresses</span>
          <b>{rowsLoading ? "…" : fmt(earnedAll)}</b>
        </div>
        <div>
          <span>Addresses checked</span>
          <b>{holders.length}</b>
        </div>
      </div>

      <div className="sk-list">
        {list.map((x) => (
          <article key={x.h} className={`sk-row is-${x.status}`}>
            <div className="sk-head">
              <div style={{ minWidth: 0 }}>
                <a className="mono sk-addr" href={addressUrl(x.h)} target="_blank" rel="noreferrer" title={x.h}>
                  {shortAddress(x.h)} ↗
                </a>
                <span className="hint">
                  {x.isContract === undefined ? "…" : x.isContract ? "Contract" : "Wallet"} · holds {compactTokens(x.balance)} ${symbol}
                  {supply ? ` (${((Number(x.balance) / Number(supply)) * 100).toFixed(2)}% of supply)` : ""}
                </span>
              </div>
              <span className={`sk-tag is-${x.status}`}>{STATUS[x.status].label}</span>
            </div>
            <div className="sk-nums">
              <div>
                <span>Uncollected</span>
                <b>{fmt(x.open)}</b>
              </div>
              <div>
                <span>Collected</span>
                <b>{fmt(x.collected)}</b>
              </div>
              <div>
                <span>Earned in total</span>
                <b>{fmt(x.earned)}</b>
              </div>
            </div>
            <p className="hint">
              {STATUS[x.status].text}
              {x.status === "redirected" && x.receiver && <> Receiver: <span className="mono">{shortAddress(x.receiver)}</span>.</>}
            </p>
          </article>
        ))}
      </div>

      <section className="sk-cta">
        <div>
          <h2>
            Stop leaving it <span>stuck.</span>
          </h2>
          <p>Coins locked in Clank Vault keep earning, and every locker can claim their share in ETH any time.</p>
        </div>
        <a className="btn btn-lime btn-lg" href={`#/lock?token=${token}`}>
          Lock ${symbol} in Clank Vault
        </a>
      </section>

      <p className="hint">
        Figures come straight from Clanker's dividend contract for this coin. "Stuck" means a contract holds uncollected
        dividends and has never collected any. Some lockers may still be able to claim; check with the locker before
        assuming the funds are lost.
      </p>
    </>
  );
}
