import { createConfig, fallback, http } from "wagmi";
import { baseAccount, injected } from "wagmi/connectors";
import { base, baseSepolia, foundry } from "viem/chains";
import { PUBLIC_RPCS, appChain } from "./chain";

const rpcUrl = import.meta.env.VITE_RPC_URL as string | undefined;
// Fail over across public Base RPCs; VITE_RPC_URL, if set, is used alone.
const transport = rpcUrl
  ? http(rpcUrl, { batch: true })
  : fallback(PUBLIC_RPCS.map((url) => http(url, { batch: true, retryCount: 3, retryDelay: 400 })));

export const config = createConfig({
  chains: [appChain],
  connectors: [
    // Browser / in-app wallets (each extension is also discovered on its own via EIP-6963) and Coinbase's smart
    // wallet through Base Account. Telemetry off: its loader injects an inline script our CSP blocks anyway.
    injected(),
    baseAccount({ appName: "Clank Vault", preference: { telemetry: false } }),
  ],
  transports: { [base.id]: transport, [baseSepolia.id]: transport, [foundry.id]: transport },
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
