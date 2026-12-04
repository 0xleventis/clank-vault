import { createConfig, fallback, http, type CreateConnectorFn } from "wagmi";
import { baseAccount, injected } from "wagmi/connectors";
import { base } from "viem/chains";
import { PUBLIC_RPCS, appChain } from "./chain";

const rpcUrl = import.meta.env.VITE_RPC_URL as string | undefined;
// Fail over across the chain's public RPCs; VITE_RPC_URL, if set, is used alone.
const transport = rpcUrl
  ? http(rpcUrl, { batch: true })
  : fallback(PUBLIC_RPCS.map((url) => http(url, { batch: true, retryCount: 3, retryDelay: 400 })));

// Browser and in-app wallets (MetaMask, Rabby, the Robinhood Wallet's browser, …; each extension is also found on
// its own via EIP-6963). Base Account (Coinbase's smart wallet) only on Base. Its telemetry is off: the loader
// injects an inline script our CSP blocks anyway.
const connectors: CreateConnectorFn[] = [injected()];
if (appChain.id === base.id) connectors.push(baseAccount({ appName: "Clank Vault", preference: { telemetry: false } }));

export const config = createConfig({
  chains: [appChain],
  connectors,
  transports: { [appChain.id]: transport } as Record<typeof appChain.id, typeof transport>,
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
