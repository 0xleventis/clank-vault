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
import { safeImage, dateText } from "../lib/locks";
import { TxStatus, WalletGate, useTx } from "../lib/tx";
import { eth, pct } from "../lib/format";
import { Avatar } from "./Avatar";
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

const rangeStyle = (v: number, min: number, max: number) =>
  ({ "--p": `${((v - min) / (max - min)) * 100}%` }) as React.CSSProperties;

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
  if (!form.name.trim()) errors.push("Give your token a name.");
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
        () => {
          window.location.hash = "#/vault";
        },
      );
    } catch (e) {
      setStep("");
      if ((e as Error).name !== "AbortError") tx.fail(e);
    } finally {
      abort.current = null;
    }
  }

  return (
    <div className="page">
      {!LAUNCHER && <NotLiveBanner />}
      <div className="eyebrow">Launch on Clanker v5</div>
      <h2 style={{ fontSize: "clamp(40px, 6vw, 64px)" }}>
        Launch with <em className="gold">conviction.</em>
      </h2>
      <p className="muted" style={{ maxWidth: 620, fontSize: 17 }}>
        One transaction launches your token on Clanker v5, makes your first buy, and can lock or vest part of it for
        1–3 months. Locked tokens keep earning holder dividends, and you claim them from your vault.
      </p>

      <div className="two-col mt">
        <div className="card form">
          <div className="row">
            <Avatar image={form.image} symbol={form.symbol || "?"} size={64} />
            <div style={{ minWidth: 0 }}>
              <div className="range-value ellipsis">${form.symbol || "TICKER"}</div>
              <div className="muted ellipsis">{form.name || "Token name"}</div>
            </div>
          </div>

          <div className="field-row">
            <label className="field">
              <span className="label">Name</span>
              <input className="input" value={form.name} maxLength={64} onChange={(e) => set("name", e.target.value)} placeholder="Golden Hour" />
            </label>
            <label className="field">
              <span className="label">Ticker</span>
              <input
                className="input"
                value={form.symbol}
                maxLength={12}
                onChange={(e) => set("symbol", e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase())}
                placeholder="GOLD"
              />
            </label>
          </div>
          <label className="field">
            <span className="label">Image link · optional</span>
            <input className="input" value={form.image} onChange={(e) => set("image", e.target.value)} placeholder="https://… or ipfs://…" />
          </label>
          <label className="field">
            <span className="label">Description · optional</span>
            <textarea className="input" rows={3} maxLength={500} value={form.description} onChange={(e) => set("description", e.target.value)} />
          </label>
          <label className="field">
            <span className="label">Website · optional</span>
            <input className="input" value={form.website} onChange={(e) => set("website", e.target.value)} placeholder="https://" />
          </label>

          <div className="divider" />

          <div className="field">
            <div className="spread">
              <span className="label">Trade tax (buy / sell)</span>
              <span className="range-value">{form.buyTaxPct}%</span>
            </div>
            <input
              type="range"
              min={minTax}
              max={maxTax}
              step={0.5}
              value={form.buyTaxPct}
              style={rangeStyle(form.buyTaxPct, minTax, maxTax)}
              onChange={(e) => {
                const v = Number(e.target.value);
                setForm((f) => ({ ...f, buyTaxPct: v, sellTaxPct: v }));
              }}
            />
            <span className="hint">Taken on every buy and sell. It pays holders, you, and Clanker.</span>
          </div>

          <div className="field">
            <div className="spread">
              <span className="label">Share of tax paid to holders</span>
              <span className="range-value">{form.holderSharePct}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={100 - Math.ceil(integratorPct)}
              step={5}
              value={form.holderSharePct}
              style={rangeStyle(form.holderSharePct, 10, 100 - Math.ceil(integratorPct))}
              onChange={(e) => set("holderSharePct", Number(e.target.value))}
            />
            <span className="hint">Locked supply earns from this share. The rest goes to you as creator fees.</span>
          </div>

          <div className="field">
            <span className="label">Minimum holding to earn dividends</span>
            <div className="seg wide">
              {MIN_HOLDINGS.map((m) => (
                <button key={m.tokens} type="button" className={form.minHolding === m.tokens ? "on" : ""} onClick={() => set("minHolding", m.tokens)}>
                  {m.label}
                </button>
              ))}
            </div>
            <span className="hint">The vault pools every lock into one holding, so small locks clear this minimum too.</span>
          </div>

          <div className="divider" />

          <label className="field">
            <span className="label">Your first buy</span>
            <div className="affix">
              <input className="input input-lg" inputMode="decimal" value={form.firstBuyEth} onChange={(e) => set("firstBuyEth", e.target.value)} placeholder="0.1" />
              <span className="suffix">ETH</span>
            </div>
            <div className="chips">
              {["0.05", "0.1", "0.25", "0.5", "1"].map((v) => (
                <button key={v} type="button" className={`chip${form.firstBuyEth === v ? " on" : ""}`} onClick={() => set("firstBuyEth", v)}>
                  {v} ETH
                </button>
              ))}
            </div>
            <span className="hint">Bought in the launch transaction, before anyone else can trade.</span>
          </label>

          <div className="toggle" onClick={() => set("lockEnabled", !form.lockEnabled)} role="switch" aria-checked={form.lockEnabled}>
            <div>
              <h3 style={{ margin: 0 }}>Lock part of my supply</h3>
              <span className="hint">Show buyers your commitment and keep earning dividends on it.</span>
            </div>
            <span className={`switch${form.lockEnabled ? " on" : ""}`} />
          </div>

          {form.lockEnabled && (
            <div className="subpanel">
              <div className="field">
                <span className="label">Mode</span>
                <div className="seg wide">
                  <button type="button" className={!form.vesting ? "on" : ""} onClick={() => set("vesting", false)}>
                    Lock: all at the end
                  </button>
                  <button type="button" className={form.vesting ? "on" : ""} onClick={() => set("vesting", true)}>
                    Vest: unlock daily
                  </button>
                </div>
              </div>
              <div className="field">
                <div className="spread">
                  <span className="label">Amount of my first buy</span>
                  <span className="range-value">{form.lockPct}%</span>
                </div>
                <input type="range" min={5} max={100} step={5} value={form.lockPct} style={rangeStyle(form.lockPct, 5, 100)} onChange={(e) => set("lockPct", Number(e.target.value))} />
              </div>
              <div className="field">
                <div className="spread">
                  <span className="label">Duration</span>
                  <span className="range-value">{form.lockDays} days</span>
                </div>
                <input
                  type="range"
                  min={LAUNCH_LOCK_DAYS.min}
                  max={LAUNCH_LOCK_DAYS.max}
                  step={1}
                  value={form.lockDays}
                  style={rangeStyle(form.lockDays, LAUNCH_LOCK_DAYS.min, LAUNCH_LOCK_DAYS.max)}
                  onChange={(e) => set("lockDays", Number(e.target.value))}
                />
                <div className="chips">
                  {[30, 45, 60, 90].map((d) => (
                    <button key={d} type="button" className={`chip${form.lockDays === d ? " on" : ""}`} onClick={() => set("lockDays", d)}>
                      {d === 30 ? "1 month" : d === 60 ? "2 months" : d === 90 ? "3 months" : "6 weeks"}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <aside className="grid sticky">
          <div className="card edge">
            <div className="card-head">
              <h3 style={{ margin: 0 }}>Summary</h3>
              <span className="pill gold">
                <span className="dot" />
                Clanker v5
              </span>
            </div>

            {locking && (
              <>
                <span className="label">Your first buy</span>
                <div className="supply-bar mt" style={{ marginTop: 8 }}>
                  <div className="locked" style={{ width: `${form.lockPct}%` }} />
                  <div className="free" />
                  <div className="lbl">
                    <span>{form.lockPct}% {form.vesting ? "vesting" : "locked"}</span>
                    <span>{100 - form.lockPct}% to wallet</span>
                  </div>
                </div>
                <p className="hint mt" style={{ marginTop: 10 }}>
                  {form.vesting
                    ? `Unlocks a little every second until ${dateText(unlockAt)}.`
                    : `Unlocks in full on ${dateText(unlockAt)}.`}{" "}
                  Earns holder dividends the whole time.
                </p>
                <div className="divider" />
              </>
            )}

            {split && (
              <>
                <span className="label">Every {form.buyTaxPct}% tax splits into</span>
                <div className="split-bar">
                  <span className="s-holders" style={{ flex: split.holders }} />
                  <span className="s-creator" style={{ flex: split.creator }} />
                  {split.platform > 0 && <span className="s-platform" style={{ flex: split.platform }} />}
                  <span className="s-protocol" style={{ flex: split.protocol }} />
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
                      Vault {pct(split.platform)}
                    </span>
                  )}
                  <span>
                    <i className="s-protocol" />
                    Clanker {pct(split.protocol)}
                  </span>
                </div>
                <div className="divider" />
              </>
            )}

            <dl className="kv">
              <div>
                <dt>Clanker launch fee</dt>
                <dd>{launchFee === undefined ? "…" : eth(launchFee)}</dd>
              </div>
              <div>
                <dt>First buy</dt>
                <dd>{eth(firstBuyWei)}</dd>
              </div>
              <div>
                <dt>
                  <strong style={{ color: "var(--text)" }}>Total</strong>
                </dt>
                <dd>
                  <strong>{launchFee === undefined ? "…" : eth(launchFee + firstBuyWei)}</strong>
                </dd>
              </div>
            </dl>

            <div className="grid mt">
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
                  {working ? "Launching…" : locking ? `Launch & ${form.vesting ? "vest" : "lock"} ${form.lockPct}%` : "Launch token"}
                </button>
              </WalletGate>
              <TxStatus state={tx.state} />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
