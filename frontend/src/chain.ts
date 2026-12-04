import { getAddress } from "viem";
import { base, baseSepolia, foundry, robinhood } from "viem/chains";

/**
 * The chain this page load targets. VITE_NETWORK=mainnet (default), testnet (Base Sepolia) or local (an anvil fork
 * at http://127.0.0.1:8545).
 *
 * On mainnet the site serves Base and Robinhood Chain. The chain is picked when the page loads: `?chain=robinhood`
 * (or `?chain=base`) in the URL, else the visitor's last choice, else Base. Switching reloads the page (see
 * `switchAppChain`), so everything below stays a plain constant for the rest of the page's life.
 */
const MAINNETS = { base, robinhood } as const;
export type ChainKey = keyof typeof MAINNETS;
const STORE_KEY = "cv-chain";

const network = (import.meta.env?.VITE_NETWORK as string | undefined) ?? "mainnet";
if (!["mainnet", "testnet", "local"].includes(network)) throw new Error("VITE_NETWORK must be one of: mainnet, testnet, local");

function pickMainnet(): ChainKey {
  const isKey = (v: string | null | undefined): v is ChainKey => !!v && v in MAINNETS;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("chain")?.toLowerCase();
    if (isKey(fromUrl)) return fromUrl;
  } catch {
    // not in a browser
  }
  try {
    const saved = window.localStorage.getItem(STORE_KEY);
    if (isKey(saved)) return saved;
  } catch {
    // storage blocked
  }
  return "base";
}

export const chainKey: ChainKey | undefined = network === "mainnet" ? pickMainnet() : undefined;
export const appChain = network === "testnet" ? baseSepolia : network === "local" ? foundry : MAINNETS[chainKey!];
/** True when the visitor can switch between Base and Robinhood Chain. */
export const MULTICHAIN = network === "mainnet";

export const CHAINS: readonly { key: ChainKey; name: string; short: string }[] = [
  { key: "base", name: "Base", short: "Base" },
  { key: "robinhood", name: "Robinhood Chain", short: "Robinhood" },
];
/** Display name of the current chain ("Base", "Robinhood Chain", …). */
export const chainName = CHAINS.find((c) => c.key === chainKey)?.name ?? appChain.name;
export const isRobinhood = appChain.id === robinhood.id;

/** Saves the choice and reloads onto the other chain, keeping the current page when it makes sense there. */
export function switchAppChain(key: ChainKey, keepHash = true) {
  try {
    window.localStorage.setItem(STORE_KEY, key);
  } catch {
    // storage blocked: the URL still carries it
  }
  const url = new URL(window.location.href);
  url.searchParams.set("chain", key);
  // A vault id means a different lock on the other chain, so land on the feed instead.
  if (!keepHash || /^#\/?v\//.test(url.hash)) url.hash = "#/";
  window.location.assign(url.toString());
}

/** `?chain=` for links that must open on this chain (vault links, shares). Empty on non-mainnet builds. */
export const chainQuery = chainKey ? `?chain=${chainKey}` : "";

/** Public RPCs, tried in order (VITE_RPC_URL, if set, is used alone). */
export const PUBLIC_RPCS: readonly string[] =
  appChain.id === base.id
    ? ["https://base-rpc.publicnode.com", "https://base.drpc.org", "https://mainnet.base.org", "https://1rpc.io/base"]
    : appChain.id === robinhood.id
      ? ["https://rpc.mainnet.chain.robinhood.com"]
      : appChain.id === baseSepolia.id
        ? ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"]
        : ["http://127.0.0.1:8545"];

const EXPLORER = appChain.blockExplorers?.default.url ?? "https://basescan.org";
/** "Basescan" on Base, "Blockscout" on Robinhood Chain. */
export const explorerName = appChain.blockExplorers?.default.name ?? "Explorer";
export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const addressUrl = (address: string) => `${EXPLORER}/address/${address}`;

/** A coin's page on Clanker (clanker.world), on Base. Elsewhere there is none we can link to, so undefined. */
export const clankerUrl = (token: string): string | undefined =>
  appChain.id === base.id ? `https://www.clanker.world/clanker/${getAddress(token)}` : undefined;

/** DexScreener's id for the chain, and its wrapped ETH (the ETH/USD reference for prices). */
export const DEXSCREENER_CHAIN = isRobinhood ? "robinhood" : "base";
/** Lowercase, for comparisons. */
export const WETH = (isRobinhood ? "0x0bd7d308f8e1639fab988df18a8011f41eacad73" : "0x4200000000000000000000000000000000000006") as `0x${string}`;
