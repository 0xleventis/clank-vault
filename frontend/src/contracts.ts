import { getAddress, type Address } from "viem";
import { base, baseSepolia, foundry, robinhood } from "viem/chains";
import { appChain } from "./chain";

/**
 * Deployments per chain. VITE_VAULT / VITE_LAUNCHER override (e.g. a local fork).
 * Robinhood Chain: the same deployer's first four transactions, so the addresses match Base.
 */
const VAULT_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC",
  [robinhood.id]: "0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};
const LAUNCHER_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0x89655050236898CFCE71Bd208e502fE1312404d8",
  [robinhood.id]: "0x89655050236898CFCE71Bd208e502fE1312404d8",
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

/** Clanker v5 per chain (a local fork of Base uses Base's addresses). */
type ClankerV5 = { factory: Address; escrow: Address; hook: Address };
const CLANKER_V5_BASE: ClankerV5 = {
  factory: "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0",
  escrow: "0x5dd237d1f716C65426CCd2FAe82B95109825FA61",
  hook: "0x5E320eA6278107968C119942E57d876c5F922AcC",
};
const CLANKER_V5_ROBINHOOD: ClankerV5 = {
  factory: "0xcA111dcdd2cE924c3378d6514fDCbC46217bcA16",
  escrow: "0xFBB6e837A2eA96d6b4beb4788c2749Cf34A997e7",
  hook: "0x565189a6780D1a50FC1792F64db8e4881119AaCC",
};
export const CLANKER_V5: ClankerV5 = appChain.id === robinhood.id ? CLANKER_V5_ROBINHOOD : CLANKER_V5_BASE;

/** Matches ClankLauncher.MIN_LOCK / MAX_LOCK and ClankVault.MIN_DURATION. */
export const LAUNCH_LOCK_DAYS = { min: 30, max: 90 } as const;
export const VAULT_MIN_DAYS = 1;

/** The $VAULT token (Clanker v5 on Base mainnet). Shown on the site; not used by any contract call. */
export const VAULT_TOKEN: Address = getAddress("0x6A744e7Bb1eB490F30783cBdD328B06f700CCCCc");
export const VAULT_TOKEN_URL = `https://basescan.org/token/${VAULT_TOKEN}`;

/** ClankVaultMarket: buy and sell locked positions. Undefined until deployed; VITE_MARKET overrides. */
const MARKET_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0x5dd9516A9c1A760f79360E63e57167656D0C9fd0",
  [robinhood.id]: "0x5dd9516A9c1A760f79360E63e57167656D0C9fd0",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};
const marketOverride = env("VITE_MARKET");
export const MARKET: Address | undefined = marketOverride ? getAddress(marketOverride) : MARKET_BY_CHAIN[appChain.id];

/**
 * Sablier Lockup contracts the market and loans accept on this chain. `alias` is the prefix in app.sablier.com
 * stream links. Robinhood Chain only has v4.0.
 */
type SablierEntry = { alias: string; version: string; address: Address };
export const SABLIER: readonly SablierEntry[] =
  appChain.id === robinhood.id
    ? [{ alias: "LK3", version: "v4.0", address: getAddress("0x548129a58bC230549DF7F9e33f27E77F6779ff0f") }]
    : [
        { alias: "LK3", version: "v4.0", address: getAddress("0xc19a09A66887017F603E5dF420ed3Cb9a5c07C0A") },
        { alias: "LK2", version: "v3.0", address: getAddress("0xe261b366f231b12fcb58d6bbd71e57faee82431d") },
        { alias: "LK", version: "v2.0", address: getAddress("0xb5D78DD3276325f5FAF3106Cc4Acc56E28e0Fe3B") },
      ];
export const SABLIER_VERSIONS = SABLIER.map((s) => s.version).join(", ");

export const sablierByAddress = (a: string) => SABLIER.find((s) => s.address.toLowerCase() === a.toLowerCase());

/** ClankVaultLoans: borrow ETH against locked positions. Undefined until deployed; VITE_LOANS overrides. */
const LOANS_BY_CHAIN: Record<number, Address | undefined> = {
  [base.id]: "0x375331864DAadD64238E49749Dc500550A0F65ee",
  [robinhood.id]: "0x375331864DAadD64238E49749Dc500550A0F65ee",
  [baseSepolia.id]: undefined,
  [foundry.id]: undefined,
};
const loansOverride = env("VITE_LOANS");
export const LOANS: Address | undefined = loansOverride ? getAddress(loansOverride) : LOANS_BY_CHAIN[appChain.id];

/** Matches ClankVaultLoans: 1 ETH per loan until 90 days after deploy (read capEndsAt per chain), 1–365 day terms. */
export const LOAN_CAP_WEI = 10n ** 18n;
export const LOAN_DAYS = { min: 1, max: 365 } as const;

/**
 * Bankr Vault (Base only): locks Bankr coins. Bankr Hook coins keep earning their holder rewards (ETH, BNKR, the
 * coin); bankrbot's Doppler coins lock without rewards. Its market and loans are copies of ours pointed at it, with
 * the same ABI for every call the site makes. VITE_BANKR_VAULT / _MARKET / _LOANS override.
 */
const BANKR_BY_CHAIN: Record<number, { vault: Address; market: Address; loans: Address } | undefined> = {
  [base.id]: {
    vault: "0x0a4cBc23C63190279Aa8f1D1C9DE89AEaCfbD807",
    market: "0xDe13fF5eD1fc174a7e0fB7cC619fe81A6B5a3feA",
    loans: "0x3aF326DA0b6189d2c0dF991715a6338fb05D99F5",
  },
};
const bankr = BANKR_BY_CHAIN[appChain.id];
const pick = (k: string, d: Address | undefined) => (env(k) ? getAddress(env(k)!) : d);
export const BANKR_VAULT: Address | undefined = pick("VITE_BANKR_VAULT", bankr?.vault);
export const BANKR_MARKET: Address | undefined = pick("VITE_BANKR_MARKET", bankr?.market);
export const BANKR_LOANS: Address | undefined = pick("VITE_BANKR_LOANS", bankr?.loans);
/** BNKR on Base (the holder rewards' third leg). */
export const BNKR: Address = getAddress("0x22af33fe49fd1fa80c7149773dde5890d3c76f3b");

/** A vault with the market and loans contracts that take its locks. */
export type VaultSet = { key: "clank" | "bankr"; vault: Address; market?: Address; loans?: Address; source: string };
export const VAULT_SETS: readonly VaultSet[] = [
  ...(VAULT ? [{ key: "clank" as const, vault: VAULT, market: MARKET, loans: LOANS, source: "Clank Vault" }] : []),
  ...(BANKR_VAULT
    ? [{ key: "bankr" as const, vault: BANKR_VAULT, market: BANKR_MARKET, loans: BANKR_LOANS, source: "Bankr Vault" }]
    : []),
];
export const CLANK_SET = VAULT_SETS.find((s) => s.key === "clank");
export const BANKR_SET = VAULT_SETS.find((s) => s.key === "bankr");
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
export const setOfVault = (a: string) => VAULT_SETS.find((s) => same(s.vault, a));
export const ANY_MARKET = VAULT_SETS.some((s) => s.market);
export const ANY_LOANS = VAULT_SETS.some((s) => s.loans);
