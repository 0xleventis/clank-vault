import {
  encodeAbiParameters,
  getAddress,
  getContractAddress,
  keccak256,
  parseEther,
  parseUnits,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { launcherAbi } from "../abis";
import { clankerFactoryAbi } from "../extAbis";
import { CLANKER_V5 } from "../contracts";
import type { MineMessage } from "./mineSalt.worker";
import type { MineRequest } from "./mine";

/** Clanker's launch scale for rates and shares: 1e8 = 100%. */
export const SCALE = 100_000_000;
export const pctToRate = (pct: number) => Math.round(pct * 1_000_000);
export const rateToPct = (rate: number | bigint) => Number(rate) / 1_000_000;

export const SYMBOL_RE = /^[A-Za-z0-9$]{1,12}$/;

/** Minimum holdings offered for dividends (whole tokens). Clanker's floor is 10,000. */
export const MIN_HOLDINGS = [
  { tokens: 10_000, label: "10K" },
  { tokens: 100_000, label: "100K" },
  { tokens: 1_000_000, label: "1M" },
  { tokens: 10_000_000, label: "10M" },
] as const;

export type LaunchForm = {
  name: string;
  symbol: string;
  image: string;
  description: string;
  website: string;
  buyTaxPct: number;
  sellTaxPct: number;
  holderSharePct: number;
  minHolding: number;
  firstBuyEth: string;
  lockEnabled: boolean;
  lockPct: number;
  vesting: boolean;
  lockDays: number;
};

/** ClankLauncher.LaunchInput in viem's shape. */
export type LaunchInput = {
  tokenName: string;
  symbol: string;
  tokenContractURI: string;
  salt: Hex;
  expectedConfigVersion: bigint;
  deadline: bigint;
  metadataKeys: readonly string[];
  metadataValues: readonly string[];
  buyTaxRate: number;
  sellTaxRate: number;
  holderShare: number;
  burnShare: number;
  minimumDividendHolding: bigint;
};

export type LockInput = { bps: number; vesting: boolean; duration: bigint };

/** Metadata in the shape clanker-sdk uses (image / metadata / context), so Clanker's own UIs show it too. */
function metadataFor(form: LaunchForm) {
  const description = form.description.trim();
  const website = form.website.trim();
  const meta: Record<string, unknown> = {};
  if (description) meta.description = description;
  if (website) meta.socialMediaUrls = [{ platform: "website", url: website }];
  return {
    keys: ["image", "metadata", "context"],
    values: [
      form.image.trim(),
      Object.keys(meta).length ? JSON.stringify(meta) : "",
      JSON.stringify({ interface: "Clank Vault" }),
    ],
  };
}

export function buildInput(form: LaunchForm, salt: Hex, configVersion: bigint, deadline: bigint): LaunchInput {
  const md = metadataFor(form);
  return {
    tokenName: form.name.trim(),
    symbol: form.symbol.trim(),
    tokenContractURI: "",
    salt,
    expectedConfigVersion: configVersion,
    deadline,
    metadataKeys: md.keys,
    metadataValues: md.values,
    buyTaxRate: pctToRate(form.buyTaxPct),
    sellTaxRate: pctToRate(form.sellTaxPct),
    holderShare: pctToRate(form.holderSharePct),
    burnShare: 0,
    minimumDividendHolding: parseUnits(String(form.minHolding), 18),
  };
}

export function buildLock(form: LaunchForm): LockInput {
  const hasBuy = safeEth(form.firstBuyEth) > 0n;
  if (!form.lockEnabled || !hasBuy) return { bps: 0, vesting: false, duration: 0n };
  return { bps: Math.round(form.lockPct * 100), vesting: form.vesting, duration: BigInt(form.lockDays * 86_400) };
}

export function safeEth(v: string): bigint {
  try {
    return v.trim() ? parseEther(v.trim()) : 0n;
  } catch {
    return 0n;
  }
}

/** What Clanker needs to predict the token address (independent of the salt). */
export async function launchTargets(client: PublicClient, launcher: Address, input: LaunchInput, creator: Address) {
  const params = await client.readContract({
    address: launcher,
    abi: launcherAbi,
    functionName: "previewLaunchParams",
    args: [input, creator],
  });
  const [initCodeHash, tokenDeployer] = await Promise.all([
    client.readContract({
      address: CLANKER_V5.factory,
      abi: clankerFactoryAbi,
      functionName: "launchTokenInitCodeHash",
      args: [params],
    }),
    client.readContract({ address: CLANKER_V5.factory, abi: clankerFactoryAbi, functionName: "tokenDeployer" }),
  ]);
  return { params, initCodeHash, tokenDeployer };
}

/** The token address Clanker will deploy for this exact input (salt included). */
export async function predictToken(client: PublicClient, launcher: Address, input: LaunchInput, creator: Address) {
  const { params, initCodeHash, tokenDeployer } = await launchTargets(client, launcher, input, creator);
  const scoped = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [launcher, params.creatorSalt]));
  return getContractAddress({ opcode: "CREATE2", from: tokenDeployer, salt: scoped, bytecodeHash: initCodeHash });
}

/** Route data for the first buy: one hop into the new launch pool (clanker-sdk's directNativeSwapXRoute). */
export function firstBuyRoute(token: Address, tickSpacing = 200): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [
          { name: "swapType", type: "uint8" },
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "poolAddress", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickSpacing", type: "int24" },
          { name: "hooks", type: "address" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    [[{ swapType: 2, tokenIn: zeroAddress, tokenOut: token, poolAddress: zeroAddress, fee: 0, tickSpacing, hooks: CLANKER_V5.hook, hookData: "0x" }]],
  );
}

/** Mines a salt in a Web Worker so the token address ends in `cccc`. */
export function mineSalt(req: MineRequest, onProgress: (tries: number) => void, signal: AbortSignal) {
  return new Promise<{ salt: Hex; token: Address; tries: number }>((resolve, reject) => {
    const worker = new Worker(new URL("./mineSalt.worker.ts", import.meta.url), { type: "module" });
    const stop = () => worker.terminate();
    signal.addEventListener("abort", () => {
      stop();
      reject(new DOMException("Cancelled", "AbortError"));
    });
    worker.onmessage = (e: MessageEvent<MineMessage>) => {
      if (e.data.type === "progress") onProgress(e.data.tries);
      else {
        stop();
        resolve({ salt: e.data.salt, token: getAddress(e.data.token), tries: e.data.tries });
      }
    };
    worker.onerror = (e) => {
      stop();
      reject(new Error(e.message || "Salt mining failed"));
    };
    worker.postMessage(req);
  });
}

/** Splits a trade's tax the way Clanker v5 does. All values in % of the trade. */
export function taxSplit(
  taxPct: number,
  holderSharePct: number,
  integratorSharePct: number,
  policy: { protocolTaxShare: number; minimumProtocolFeeRate: number; maximumProtocolFeeRate: number },
) {
  const protocol = Math.min(
    Math.max((taxPct * policy.protocolTaxShare) / SCALE, rateToPct(policy.minimumProtocolFeeRate)),
    rateToPct(policy.maximumProtocolFeeRate),
    taxPct,
  );
  const rest = taxPct - protocol;
  const holders = (rest * holderSharePct) / 100;
  const platform = (rest * integratorSharePct) / 100;
  return { protocol, holders, platform, creator: rest - holders - platform };
}
