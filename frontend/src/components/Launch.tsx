import { useMemo, useRef, useState } from "react";
import { zeroAddress, zeroHash, type Hex, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import { launcherAbi } from "../abis";
import { clankerFactoryAbi } from "../extAbis";
import { CLANKER_V5, LAUNCHER, LAUNCH_LOCK_DAYS } from "../contracts";
import { appChain } from "../chain";
import {
  MIN_HOLDINGS,
  SYMBOL_RE,
  buildInput,
  buildLock,
  firstBuyRoute,
  launchTargets,
  mineSalt,
  predictToken,
  rateToPct,
  safeEth,
  taxSplit,
  type LaunchForm,
} from "../lib/launch";
import { safeImage, dateText, lockIdsFromReceipt, vaultHref } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { eth, pct } from "../lib/format";
import { Avatar } from "./Avatar";
import { FeedCard } from "./FeedCard";
import { ImagePicker } from "./ImagePicker";
import { NotLiveBanner } from "./NotDeployed";

const DEFAULTS: LaunchForm = {
  name: "",
  symbol: "",
  image: "",
  description: "",
  website: "",
  buyTaxPct: 3,
  sellTaxPct: 3,
  holderSharePct: 40,
  minHolding: 100_000,
  firstBuyEth: "0.1",
  lockEnabled: true,
  lockPct: 50,
  vesting: false,
  lockDays: 60,
};

const BUY_PRESETS = ["0.05", "0.1", "0.25", "0.5", "1"];
const DAY_PRESETS = [30, 45, 60, 90];

export function Launch() {
  const { address } = useAccount();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [form, setForm] = useState<LaunchForm>(DEFAULTS);
  const [step, setStep] = useState("");
  const abort = useRef<AbortController | null>(null);
  const set = <K extends keyof LaunchForm>(k: K, v: LaunchForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const { data: cfg } = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "taxPolicy", chainId: appChain.id },
      { address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "nativeLaunchFee", chainId: appChain.id },
      { address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "launchCreationEnabled", chainId: appChain.id },
      { address: LAUNCHER!, abi: launcherAbi, functionName: "integratorShare", chainId: appChain.id },
    ],
    query: { enabled: !!LAUNCHER },
  });
  const [policy, launchFee, launchesOpen, integratorShare] = cfg ?? [];

  const bounds = policy?.[0];
  const minTax = bounds ? rateToPct(bounds.minimumBuyTaxRate) : 1;
  const maxTax = bounds ? rateToPct(bounds.maximumBuyTaxRate) : 10;
  const integratorPct = integratorShare ? integratorShare / 1e6 : 0;

  const split = useMemo(() => {
    if (!policy) return undefined;
    const p = policy[1];
    return taxSplit(form.buyTaxPct, form.holderSharePct, integratorPct, p);
  }, [policy, form.buyTaxPct, form.holderSharePct, integratorPct]);

  const firstBuyWei = safeEth(form.firstBuyEth);
  const firstBuyBad = form.firstBuyEth.trim() !== "" && firstBuyWei === 0n && Number(form.firstBuyEth) !== 0;
  const locking = form.lockEnabled && firstBuyWei > 0n;
  const unlockAt = Math.floor(Date.now() / 1000) + form.lockDays * 86_400;

  const errors: string[] = [];
  if (!form.name.trim()) errors.push("Give your coin a name.");
  if (new TextEncoder().encode(form.name.trim()).length > 64) errors.push("Name is too long (64 bytes max).");
  if (!SYMBOL_RE.test(form.symbol.trim())) errors.push("Ticker: 1–12 letters or digits.");
  if (form.image.trim() && !safeImage(form.image)) errors.push("Image must be an https:// or ipfs:// link.");
  if (form.buyTaxPct < minTax || form.buyTaxPct > maxTax || form.sellTaxPct < minTax || form.sellTaxPct > maxTax)
    errors.push(`Taxes must be between ${minTax}% and ${maxTax}%.`);
  if (form.holderSharePct <= 0 || form.holderSharePct + integratorPct > 100) errors.push("Pick a holder share.");
  if (firstBuyBad) errors.push("Enter a first buy like 0.1.");
  if (form.lockEnabled && firstBuyWei === 0n) errors.push("Locking needs a first buy: it locks part of what you buy.");

  const working = !!step || tx.busy;

  async function submit() {
    if (!client || !address || !LAUNCHER || launchFee === undefined) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      setStep("Reading Clanker's launch settings…");
      const [configVersion, fee] = await Promise.all([
        client.readContract({ address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "configVersion" }),
        client.readContract({ address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "nativeLaunchFee" }),
      ]);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 15 * 60);
      const draft = buildInput(form, zeroHash, configVersion, deadline);
      const { initCodeHash, tokenDeployer } = await launchTargets(client, LAUNCHER, draft, address);

      setStep("Minting your token address (…cccc)…");
      const mined = await mineSalt(
        { creator: address, launcher: LAUNCHER, tokenDeployer, initCodeHash },
        (tries) => setStep(`Minting your token address (…cccc) · ${tries.toLocaleString()} tries`),
        ctrl.signal,
      );
      const input = buildInput(form, mined.salt as Hex, configVersion, deadline);
      const predicted = await predictToken(client, LAUNCHER, input, address);
      if (predicted.toLowerCase() !== mined.token.toLowerCase()) throw new Error("Token address check failed. Try again.");

      const buy = {
        fundingToken: zeroAddress,
        amountIn: firstBuyWei,
        // Launch and first buy are atomic: nobody can trade ahead of it. Clanker requires a nonzero minimum.
        minAmountOut: firstBuyWei > 0n ? 1n : 0n,
        routeData: firstBuyWei > 0n ? firstBuyRoute(predicted) : ("0x" as Hex),
      };
      const lockIn = buildLock(form);
      const value = fee + firstBuyWei;
      await client.simulateContract({
        account: address,
        address: LAUNCHER,
        abi: launcherAbi,
        functionName: "launch",
        args: [input, buy, lockIn],
        value,
      });
      setStep("");
      await tx.run(
        () =>
          writeContractAsync({
            address: LAUNCHER!,
            abi: launcherAbi,
            functionName: "launch",
            args: [input, buy, lockIn],
            value,
            chainId: appChain.id,
          }),
        (_hash, receipt) => {
          // Launched with a lock → open the new vault's page; without one → My vault.
          const [id] = lockIdsFromReceipt(receipt);
          window.location.hash = id !== undefined ? vaultHref(id) : "#/vault";
        },
      );
    } catch (e) {
      setStep("");
      if ((e as Error).name !== "AbortError") tx.fail(e);
    } finally {
      abort.current = null;
    }
  }

  const sym = form.symbol || "TICKER";

  return (
    <div className="page">
      {!LAUNCHER && <NotLiveBanner />}
      <div className="page-h">
        <h1>Launch a coin</h1>
        <p>
          Deploys on Clanker v5 with your first buy in the same transaction. Lock some of it for 1–3 months and it
          keeps earning holder dividends.
        </p>
      </div>

      <div className="two-col">
        <div className="panel">
          <div className="f-head">
            <Avatar image={form.image} symbol={sym} size={76} />
            <div className="f2">
              <label className="field">
                <span className="flabel">Name</span>
                <input className="input" value={form.name} maxLength={64} onChange={(e) => set("name", e.target.value)} placeholder="Golden Hour" />
              </label>
              <label className="field">
                <span className="flabel">Ticker</span>
                <input
                  className="input"
                  value={form.symbol}
                  maxLength={12}
                  onChange={(e) => set("symbol", e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase())}
                  placeholder="GOLD"
                />
              </label>
            </div>
          </div>
          <ImagePicker value={form.image} onChange={(url) => set("image", url)} />
          <label className="field">
            <span className="flabel">Description</span>
            <textarea className="input" rows={3} maxLength={500} value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="What's the coin about?" />
          </label>

          <div className="field">
            <label className="flabel" htmlFor="first-buy">
              First buy
            </label>
            <div className="amount">
              <input id="first-buy" className="input" inputMode="decimal" value={form.firstBuyEth} onChange={(e) => set("firstBuyEth", e.target.value)} placeholder="0.1" />
              <span>ETH</span>
            </div>
            <div className="chips">
              {BUY_PRESETS.map((v) => (
                <button key={v} type="button" className={form.firstBuyEth === v ? "on" : ""} onClick={() => set("firstBuyEth", v)}>
                  {v}
                </button>
              ))}
            </div>
            <span className="hint">Bought in the launch transaction, before anyone else can trade.</span>
          </div>

          <div className={`lockbox${form.lockEnabled ? " on" : ""}`}>
            <button type="button" className="switch-row" role="switch" aria-checked={form.lockEnabled} onClick={() => set("lockEnabled", !form.lockEnabled)}>
              <span>
                <strong>Lock part of my buy</strong>
                <span className="hint">Locked coins keep earning dividends</span>
              </span>
              <span className={`switch${form.lockEnabled ? " on" : ""}`} />
            </button>
            {form.lockEnabled && (
              <>
                <div className="field">
                  <div className="ftop">
                    <label htmlFor="lock-pct">How much</label>
                    <b>{form.lockPct}%</b>
                  </div>
                  <input id="lock-pct" type="range" min={5} max={100} step={5} value={form.lockPct} onChange={(e) => set("lockPct", Number(e.target.value))} />
                </div>
                <div className="field">
                  <div className="ftop">
                    <label htmlFor="lock-days">How long</label>
                    <b>{form.lockDays} days</b>
                  </div>
                  <input
                    id="lock-days"
                    type="range"
                    min={LAUNCH_LOCK_DAYS.min}
                    max={LAUNCH_LOCK_DAYS.max}
                    step={1}
                    value={form.lockDays}
                    onChange={(e) => set("lockDays", Number(e.target.value))}
                  />
                  <div className="chips">
                    {DAY_PRESETS.map((d) => (
                      <button key={d} type="button" className={form.lockDays === d ? "on" : ""} onClick={() => set("lockDays", d)}>
                        {d} days
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <span className="flabel">Unlock style</span>
                  <div className="chips">
                    <button type="button" className={!form.vesting ? "on" : ""} onClick={() => set("vesting", false)}>
                      All at the end
                    </button>
                    <button type="button" className={form.vesting ? "on" : ""} onClick={() => set("vesting", true)}>
                      Drip out (vest)
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          <details className="adv">
            <summary>Tax and extras</summary>
            <div>
              <div className="field">
                <div className="ftop">
                  <label htmlFor="tax">Trade tax (buy and sell)</label>
                  <b>{form.buyTaxPct}%</b>
                </div>
                <input
                  id="tax"
                  type="range"
                  min={minTax}
                  max={maxTax}
                  step={0.5}
                  value={form.buyTaxPct}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setForm((f) => ({ ...f, buyTaxPct: v, sellTaxPct: v }));
                  }}
                />
                <span className="hint">Taken on every buy and sell. It pays holders, you, and Clanker.</span>
              </div>
              <div className="field">
                <div className="ftop">
                  <label htmlFor="holders">Share of tax paid to holders</label>
                  <b>{form.holderSharePct}%</b>
                </div>
                <input
                  id="holders"
                  type="range"
                  min={10}
                  max={100 - Math.ceil(integratorPct)}
                  step={5}
                  value={form.holderSharePct}
                  onChange={(e) => set("holderSharePct", Number(e.target.value))}
                />
                <span className="hint">Locked supply earns from this share. The rest goes to you as creator fees.</span>
              </div>
              <div className="field">
                <span className="flabel">Minimum holding to earn</span>
                <div className="chips">
                  {MIN_HOLDINGS.map((m) => (
                    <button key={m.tokens} type="button" className={form.minHolding === m.tokens ? "on" : ""} onClick={() => set("minHolding", m.tokens)}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <span className="hint">The vault pools every lock into one holding, so small locks clear this too.</span>
              </div>
              <label className="field">
                <span className="flabel">Website</span>
                <input className="input" value={form.website} onChange={(e) => set("website", e.target.value)} placeholder="https://" />
              </label>
            </div>
          </details>
        </div>

        <aside className="side">
          <span className="label">How it shows in the feed</span>
          <FeedCard
            symbol={sym}
            name={form.name || "Your coin"}
            image={form.image}
            vesting={form.vesting}
            sub={locking ? `$${sym} · ${form.lockPct}% of first buy locked` : `$${sym} · nothing locked`}
            progress={0}
            meta={locking ? [`${form.lockDays}d left`, "by you", "just now"] : ["by you", "just now"]}
            earned="0 ETH"
            ready="0 ETH"
          />

          <div className="panel" style={{ gap: 14 }}>
            <dl className="rows">
              <div>
                <dt>First buy</dt>
                <dd>{eth(firstBuyWei)}</dd>
              </div>
              <div>
                <dt>Locked</dt>
                <dd>{locking ? `${form.lockPct}% · ${form.vesting ? "vest" : "lock"}` : "None"}</dd>
              </div>
              <div>
                <dt>Unlocks</dt>
                <dd>{locking ? dateText(unlockAt) : "—"}</dd>
              </div>
              <div>
                <dt>Clanker launch fee</dt>
                <dd>{launchFee === undefined ? "—" : eth(launchFee)}</dd>
              </div>
              <div>
                <dt>Total</dt>
                <dd>{launchFee === undefined ? "—" : eth(launchFee + firstBuyWei)}</dd>
              </div>
            </dl>

            {split && (
              <div className="field">
                <span className="hint">Every {form.buyTaxPct}% trade tax goes to</span>
                <div className="split">
                  <i className="s-holders" style={{ flex: split.holders }} />
                  <i className="s-creator" style={{ flex: split.creator }} />
                  {split.platform > 0 && <i className="s-platform" style={{ flex: split.platform }} />}
                  <i className="s-protocol" style={{ flex: split.protocol }} />
                </div>
                <div className="legend">
                  <span>
                    <i className="s-holders" />
                    Holders {pct(split.holders)}
                  </span>
                  <span>
                    <i className="s-creator" />
                    You {pct(split.creator)}
                  </span>
                  {split.platform > 0 && (
                    <span>
                      <i className="s-platform" />
                      Platform {pct(split.platform)}
                    </span>
                  )}
                  <span>
                    <i className="s-protocol" />
                    Clanker {pct(split.protocol)}
                  </span>
                </div>
              </div>
            )}

            {launchesOpen === false && <p className="warn">Clanker has paused new launches.</p>}
            {errors.length > 0 && (form.name || form.symbol) && <p className="note">{errors[0]}</p>}
            {step && (
              <p className="note">
                {step}{" "}
                <button className="btn btn-sm btn-ghost" onClick={() => abort.current?.abort()}>
                  Cancel
                </button>
              </p>
            )}
            <WalletGate>
              <button
                className="btn btn-primary btn-lg full"
                disabled={!LAUNCHER || working || errors.length > 0 || launchesOpen === false || launchFee === undefined}
                onClick={submit}
              >
                {working ? "Launching…" : locking ? `Launch $${sym} & ${form.vesting ? "vest" : "lock"} ${form.lockPct}%` : `Launch $${sym}`}
              </button>
            </WalletGate>
            <TxStatus state={tx.state} />
          </div>
        </aside>
      </div>
    </div>
  );
}
