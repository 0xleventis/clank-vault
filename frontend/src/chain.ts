import { base, baseSepolia, foundry } from "viem/chains";

/**
 * The one chain this build targets. VITE_NETWORK=mainnet (Base, default), testnet (Base Sepolia) or local
 * (an anvil fork at http://127.0.0.1:8545, for testing against a local deployment).
 */
const NETWORKS = { mainnet: base, testnet: baseSepolia, local: foundry } as const;
const selected = ((import.meta.env?.VITE_NETWORK as string | undefined) ?? "mainnet") as keyof typeof NETWORKS;
if (!(selected in NETWORKS)) throw new Error(`VITE_NETWORK must be one of: ${Object.keys(NETWORKS).join(", ")}`);

export const appChain = NETWORKS[selected];

/** Public RPCs, tried in order (VITE_RPC_URL, if set, is used alone). */
export const PUBLIC_RPCS: readonly string[] =
  appChain.id === base.id
    ? ["https://base-rpc.publicnode.com", "https://base.drpc.org", "https://mainnet.base.org", "https://1rpc.io/base"]
    : appChain.id === baseSepolia.id
      ? ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"]
      : ["http://127.0.0.1:8545"];

const EXPLORER = appChain.blockExplorers?.default.url ?? "https://basescan.org";
export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const addressUrl = (address: string) => `${EXPLORER}/address/${address}`;
