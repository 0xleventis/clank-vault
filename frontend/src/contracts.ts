import { getAddress, type Address } from "viem";
import { base, baseSepolia, foundry } from "viem/chains";
import { appChain } from "./chain";

/** Deployments per chain. VITE_VAULT / VITE_LAUNCHER override (e.g. a local fork). */
const VAULT_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};
const LAUNCHER_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0x89655050236898CFCE71Bd208e502fE1312404d8",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};

const env = (k: string) => (import.meta.env[k] as string | undefined) || undefined;
const vaultOverride = env("VITE_VAULT");
const launcherOverride = env("VITE_LAUNCHER");

export const VAULT: Address | undefined = vaultOverride ? getAddress(vaultOverride) : VAULT_BY_CHAIN[appChain.id];
export const LAUNCHER: Address | undefined = launcherOverride
  ? getAddress(launcherOverride)
  : LAUNCHER_BY_CHAIN[appChain.id];
export const DEPLOYED = !!VAULT && !!LAUNCHER;

/** Clanker v5 on Base (a local fork of Base uses the same addresses). */
export const CLANKER_V5 = {
  factory: "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0",
  escrow: "0x5dd237d1f716C65426CCd2FAe82B95109825FA61",
  hook: "0x5E320eA6278107968C119942E57d876c5F922AcC",
} as const satisfies Record<string, Address>;

/** Matches ClankLauncher.MIN_LOCK / MAX_LOCK and ClankVault.MIN_DURATION. */
export const LAUNCH_LOCK_DAYS = { min: 30, max: 90 } as const;
export const VAULT_MIN_DAYS = 1;

/** The $VAULT token (Clanker v5 on Base mainnet). Shown on the site; not used by any contract call. */
export const VAULT_TOKEN: Address = getAddress("0x6A744e7Bb1eB490F30783cBdD328B06f700CCCCc");
export const VAULT_TOKEN_URL = `https://basescan.org/token/${VAULT_TOKEN}`;
