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

/** ClankVaultMarket: buy and sell locked positions. Undefined until deployed; VITE_MARKET overrides. */
const MARKET_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0x5dd9516A9c1A760f79360E63e57167656D0C9fd0",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};
const marketOverride = env("VITE_MARKET");
export const MARKET: Address | undefined = marketOverride ? getAddress(marketOverride) : MARKET_BY_CHAIN[appChain.id];

/** Sablier Lockup contracts the market accepts (Base). `alias` is the prefix in app.sablier.com stream links. */
export const SABLIER = [
  { alias: "LK3", version: "v4.0", address: getAddress("0xc19a09A66887017F603E5dF420ed3Cb9a5c07C0A") },
  { alias: "LK2", version: "v3.0", address: getAddress("0xe261b366f231b12fcb58d6bbd71e57faee82431d") },
  { alias: "LK", version: "v2.0", address: getAddress("0xb5D78DD3276325f5FAF3106Cc4Acc56E28e0Fe3B") },
] as const;

export const sablierByAddress = (a: string) => SABLIER.find((s) => s.address.toLowerCase() === a.toLowerCase());

/** ClankVaultLoans: borrow ETH against locked positions. Undefined until deployed; VITE_LOANS overrides. */
const LOANS_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0x375331864DAadD64238E49749Dc500550A0F65ee",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};
const loansOverride = env("VITE_LOANS");
export const LOANS: Address | undefined = loansOverride ? getAddress(loansOverride) : LOANS_BY_CHAIN[appChain.id];

/** Matches ClankVaultLoans: 1 ETH per loan until 90 days after deploy, 1–365 day terms. */
export const LOAN_CAP_WEI = 10n ** 18n;
export const LOAN_DAYS = { min: 1, max: 365 } as const;
