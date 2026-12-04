import { useMemo, useState } from "react";
import { formatUnits, getAddress, isAddress, zeroAddress, type Address } from "viem";
import { usePublicClient, useReadContracts } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { clankerFactoryAbi, dividendAbi, tokenAbi } from "../extAbis";
import { CLANKER_V5, VAULT } from "../contracts";
import { addressUrl, appChain, WETH, chainName, isRobinhood } from "../chain";
import { useCopy } from "../lib/copy";
import { compactTokens, shortAddress } from "../lib/format";
import { Avatar } from "./Avatar";

/** Manually added addresses, and contracts taken from the top-holders list. */
const MAX_MANUAL = 8;
const MAX_FOUND = 20;
const BLOCKSCOUT = isRobinhood ? "https://robinhoodchain.blockscout.com/api/v2" : "https://base.blockscout.com/api/v2";

type Status = "stuck" | "claimable" | "collects" | "vault" | "excluded" | "redirected" | "idle";
const STATUS: Record<Status, { label: string; text: string }> = {
  stuck: {
    label: "Stuck",
    text: "Built up under a contract that has never collected. Unless it can claim from Clanker itself, nobody can.",
  },
  claimable: { label: "Unclaimed", text: "A regular wallet. Its owner can still claim this." },
  collects: { label: "Collecting", text: "This address has collected dividends before, so it can claim from Clanker." },
  vault: { label: "Clank Vault", text: "Clank Vault collects this and pays it to its lockers." },
  excluded: { label: "Excluded", text: "Clanker has excluded this address from dividends, so it earns nothing." },
  redirected: { label: "Redirected", text: "Clanker sends this address's dividends to another address." },
  idle: { label: "Not earning", text: "Nothing has built up here yet: it may hold less than the dividend minimum." },
};
/** Statuses worth showing up front; the rest fold under "Show other contracts". */
const NOTABLE: Status[] = ["stuck", "claimable", "redirected", "vault", "collects"];

type Candidate = { address: Address; name?: string; isContract?: boolean; source: "holders" | "manual" | "vault" };

/** Reads the shareable query in the hash: #/stuck?token=0x…&h=0x…,0x… (h is optional). */
function initial() {
  const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  return { token: q.get("token") ?? "", manual: (q.get("h") ?? "").split(",").filter(Boolean).join("\n") };
}

function parseAddresses(text: string) {
  const parts = text.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean);
  const good: Address[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    if (isAddress(p, { strict: false })) {
      const a = getAddress(p);
      if (!good.includes(a)) good.push(a);
    } else bad.push(p);
  }
  return { good: good.slice(0, MAX_MANUAL), bad, tooMany: good.length > MAX_MANUAL };
}

/** #/stuck: how much of a coin's holder dividends sit uncollected under the contracts that hold it. */
export function StuckChecker() {
  const start = useMemo(initial, []);
  const [tokenText, setTokenText] = useState(start.token);
  const [manualText, setManualText] = useState(start.manual);
  const [query, setQuery] = useState(() =>
    isAddress(start.token, { strict: false })
      ? { token: getAddress(start.token), manual: parseAddresses(start.manual).good }
      : undefined,
  );

  const manual = parseAddresses(manualText);
  const tokenOk = isAddress(tokenText.trim(), { strict: false });
  const problems: string[] = [];
  if (tokenText.trim() && !tokenOk) problems.push("That isn't a valid coin address.");
  if (manual.bad.length) problems.push(`Not an address: ${manual.bad.slice(0, 2).join(", ")}${manual.bad.length > 2 ? "…" : ""}`);
  if (manual.tooMany) problems.push(`Only the first ${MAX_MANUAL} extra addresses are checked.`);

  function check(e: React.FormEvent) {
    e.preventDefault();
    if (!tokenOk) return;
    const token = getAddress(tokenText.trim());
    setQuery({ token, manual: manual.good });
    const h = manual.good.length ? `&h=${manual.good.join(",")}` : "";
    window.history.replaceState(null, "", `#/stuck?token=${token}${h}`);
  }

  return (
    <div className="page">
      <div className="page-h">
        <h1>
          Stuck <span className="hl">ETH</span> checker
        </h1>
        <p>
          Clanker v5 pays holder dividends to whatever address holds the coins. When supply sits in another locker, that
          locker is the holder, and only it can claim. Paste a coin to see how much has built up.
        </p>
      </div>

      <form className="panel" onSubmit={check}>
        <div className="sk-one">
          <label className="field">
            <span className="flabel">Coin address</span>
            <input
              className="input mono"
              value={tokenText}
              onChange={(e) => setTokenText(e.target.value)}
              placeholder="0x…cccc"
              spellCheck={false}
            />
          </label>
          <button className="btn btn-primary btn-lg" type="submit" disabled={!tokenOk}>
            Check
          </button>
        </div>
        <details className="adv" open={!!start.manual}>
          <summary>Add a locker address yourself</summary>
          <div>
            <label className="field">
              <span className="flabel">Optional: extra addresses to check</span>
              <textarea
                className="input mono"
                rows={3}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={"0x… one per line (up to 8)"}
                spellCheck={false}
              />
              <span className="hint">
                The check finds lockers among the coin's top holders. Add one here if it holds a small share, or if the
                holders list can't load.
              </span>
            </label>
          </div>
        </details>
        {problems.map((p) => (
          <p key={p} className="note">
            {p}
          </p>
        ))}
      </form>

      {query ? (
        <Results key={`${query.token}-${query.manual.join()}`} token={query.token} manual={query.manual} />
      ) : (
        <div className="empty">
          <h3>Paste a coin address</h3>
          <p>
            The check looks through the coin's biggest holders, finds the contracts among them, and reads Clanker's public
            dividend contract for each. No wallet needed, nothing is sent.
          </p>
        </div>
      )}
    </div>
  );
}

type HolderItem = { address?: { hash?: string; is_contract?: boolean; name?: string | null } };

/** Top holders of `token` from Blockscout, keeping only contracts (lockers, pools, vaults). */
async function fetchContractHolders(token: Address): Promise<Candidate[]> {
  const res = await fetch(`${BLOCKSCOUT}/tokens/${token}/holders`);
  if (!res.ok) throw new Error(`Holders list unavailable (${res.status})`);
  const json = (await res.json()) as { items?: HolderItem[] };
  const out: Candidate[] = [];
  for (const it of json.items ?? []) {
    const hash = it.address?.hash;
    if (!hash || !isAddress(hash, { strict: false }) || !it.address?.is_contract) continue;
    out.push({ address: getAddress(hash), name: it.address.name ?? undefined, isContract: true, source: "holders" });
    if (out.length >= MAX_FOUND) break;
  }
  return out;
}

function Results({ token, manual }: { token: Address; manual: Address[] }) {
  const client = usePublicClient({ chainId: appChain.id });
  const share = useCopy();
  const [showAll, setShowAll] = useState(false);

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

  const holdersQ = useQuery({
    queryKey: ["contract-holders", token],
    queryFn: () => fetchContractHolders(token),
    enabled: isV5,
    staleTime: 300_000,
    retry: 1,
  });

  /** Everyone to check: contracts among the top holders, Clank Vault, and any manual additions. */
  const candidates = useMemo<Candidate[]>(() => {
    const list: Candidate[] = [];
    const seen = new Set<string>();
    const add = (c: Candidate) => {
      const k = c.address.toLowerCase();
      if (k === token.toLowerCase() || seen.has(k)) return;
      seen.add(k);
      list.push(c);
    };
    if (VAULT) add({ address: VAULT, name: "Clank Vault", isContract: true, source: "vault" });
    manual.forEach((a) => add({ address: a, source: "manual" }));
    (holdersQ.data ?? []).forEach(add);
    return list;
  }, [holdersQ.data, manual, token]);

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
      ? candidates.flatMap((c) => [
          { address: token, abi: tokenAbi, functionName: "balanceOf", args: [c.address], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "accumulativeDividendOf", args: [c.address], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "withdrawnDividends", args: [c.address], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "withdrawableDividendOf", args: [c.address], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "excludedFromDividends", args: [c.address], chainId: appChain.id } as const,
          { address: dividend!, abi: dividendAbi, functionName: "receiverOf", args: [c.address], chainId: appChain.id } as const,
        ])
      : [],
    query: { enabled: isV5 && candidates.length > 0 },
  });

  // Manually added addresses: find out whether each is a contract or a wallet.
  const unknown = useMemo(() => candidates.filter((c) => c.isContract === undefined).map((c) => c.address), [candidates]);
  const { data: codes } = useQuery({
    queryKey: ["bytecode", appChain.id, unknown],
    queryFn: () => Promise.all(unknown.map((a) => client!.getCode({ address: a }).then((c) => !!c && c !== "0x"))),
    enabled: !!client && unknown.length > 0,
    staleTime: 600_000,
  });

  const list = useMemo(() => {
    if (!rows) return [];
    return candidates
      .map((c, i) => {
        const r = (k: number) => rows[i * 6 + k]?.result;
        const balance = (r(0) as bigint | undefined) ?? 0n;
        const earned = (r(1) as bigint | undefined) ?? 0n;
        const collected = (r(2) as bigint | undefined) ?? 0n;
        const open = (r(3) as bigint | undefined) ?? 0n;
        const excluded = r(4) === true;
        const receiver = r(5) as Address | undefined;
        const isContract = c.isContract ?? codes?.[unknown.indexOf(c.address)];
        const redirected = !!receiver && receiver !== zeroAddress && receiver.toLowerCase() !== c.address.toLowerCase();
        let status: Status;
        if (c.source === "vault") status = "vault";
        else if (excluded) status = "excluded";
        else if (redirected) status = "redirected";
        else if (earned === 0n) status = "idle";
        else if (isContract) status = open > 0n && collected === 0n ? "stuck" : "collects";
        else status = open > 0n ? "claimable" : "collects";
        return { ...c, balance, earned, collected, open, receiver, isContract, status };
      })
      .sort((a, b) => {
        const rank = (s: Status) => (s === "stuck" ? 0 : NOTABLE.includes(s) ? 1 : 2);
        return rank(a.status) - rank(b.status) || (b.open > a.open ? 1 : b.open < a.open ? -1 : 0);
      });
  }, [rows, codes, candidates, unknown]);

  const notable = list.filter((x) => NOTABLE.includes(x.status) || x.source === "manual");
  const others = list.filter((x) => !notable.includes(x));
  const stuckRows = list.filter((x) => x.status === "stuck");
  const stuck = stuckRows.reduce((s, x) => s + x.open, 0n);
  const lockersFound = (holdersQ.data ?? []).length;

  if (coinLoading)
    return (
      <div className="empty">
        <p>Reading the coin…</p>
      </div>
    );
  if (coin?.[0]?.status !== "success")
    return (
      <div className="empty">
        <h3>Couldn't reach {chainName}</h3>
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

  const busy = holdersQ.isLoading || rowsLoading;
  const shareText =
    stuck > 0n
      ? `${fmt(stuck)} of $${symbol} holder dividends are stuck in a locker nobody can claim from. Check any Clanker coin:`
      : `Check how much of a Clanker coin's holder dividends are stuck in lockers:`;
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
          <a
            className="btn btn-sm"
            href={`https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(link)}`}
            target="_blank"
            rel="noreferrer"
          >
            Share on X
          </a>
        </div>
      </section>

      <div className="tiles">
        <div>
          <span>Stuck in contracts</span>
          <b>{busy ? "…" : fmt(stuck)}</b>
        </div>
        <div>
          <span>Contracts with stuck dividends</span>
          <b>{busy ? "…" : stuckRows.length}</b>
        </div>
        <div>
          <span>Contracts checked</span>
          <b>{busy ? "…" : list.filter((x) => x.isContract).length}</b>
        </div>
        <div>
          <span>Paid in</span>
          <b>{unit}</b>
        </div>
      </div>

      {holdersQ.isError && (
        <p className="warn">
          Couldn't load this coin's holders list just now, so only Clank Vault{manual.length ? " and your added addresses" : ""}{" "}
          were checked. Add a locker's address under "Add a locker address yourself", or try again in a minute.
        </p>
      )}
      {holdersQ.isSuccess && lockersFound === 0 && (
        <p className="note">No contracts among this coin's top holders besides the ones below.</p>
      )}

      {busy ? (
        <div className="empty">
          <p>Finding lockers and reading their dividends…</p>
        </div>
      ) : (
        <div className="sk-list">
          {notable.map((x) => (
            <Row key={x.address} x={x} symbol={symbol} supply={supply} fmt={fmt} />
          ))}
          {others.length > 0 && (
            <>
              <button type="button" className="btn sk-more" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
                {showAll ? "Hide" : "Show"} {others.length} other contract{others.length === 1 ? "" : "s"} (excluded or not
                earning)
              </button>
              {showAll && others.map((x) => <Row key={x.address} x={x} symbol={symbol} supply={supply} fmt={fmt} />)}
            </>
          )}
        </div>
      )}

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
        Lockers are found among the coin's top holders (via Blockscout); figures come straight from Clanker's dividend
        contract. "Stuck" means a contract holds uncollected dividends and has never collected any. Some lockers may still
        be able to claim; check with the locker before assuming the funds are lost.
      </p>
    </>
  );
}

type RowData = Candidate & {
  balance: bigint;
  earned: bigint;
  collected: bigint;
  open: bigint;
  receiver?: Address;
  isContract?: boolean;
  status: Status;
};

function Row({ x, symbol, supply, fmt }: { x: RowData; symbol: string; supply?: bigint; fmt: (n: bigint) => string }) {
  const kind = x.isContract === undefined ? "…" : x.isContract ? "Contract" : "Wallet";
  const share = supply ? ` (${((Number(x.balance) / Number(supply)) * 100).toFixed(2)}% of supply)` : "";
  return (
    <article className={`sk-row is-${x.status}`}>
      <div className="sk-head">
        <div style={{ minWidth: 0 }}>
          <a className="mono sk-addr" href={addressUrl(x.address)} target="_blank" rel="noreferrer" title={x.address}>
            {x.name ? `${x.name} · ` : ""}
            {shortAddress(x.address)} ↗
          </a>
          <span className="hint">
            {kind} · holds {compactTokens(x.balance)} ${symbol}
            {share}
            {x.source === "manual" ? " · added by you" : ""}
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
        {x.status === "redirected" && x.receiver && (
          <>
            {" "}
            Receiver: <span className="mono">{shortAddress(x.receiver)}</span>.
          </>
        )}
      </p>
    </article>
  );
}
