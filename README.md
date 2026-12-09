# Clank Vault

A locker and vester for Clanker v5 tokens on Base that **keeps paying holder dividends to the people who lock**.

Clanker v5 tokens send part of every trade's tax to holders. Usually, tokens in a locker earn dividends nobody can
claim, because the locker contract is the holder. In `ClankVault`, the vault is the holder and passes its
dividends on: it pulls its own dividends from the token's TaxDividend contract and credits them pro-rata to each
lock's remaining tokens. Lock owners claim them in ETH at any time.

## Contracts

| Contract | What it does |
| --- | --- |
| `src/ClankVault.sol` | Ownerless, immutable. `lock(token, amount, owner, end, vesting)`, `claim`, `claimMany`, `release`, `extend`, `transferLock`. Cliff locks or linear vests, minimum 1 day. |
| `src/ClankLauncher.sol` | Launches a Clanker v5 token (ETH pair) with a first buy, and can lock or vest `bps` of the bought tokens in the vault for 30–90 days. Platform cut: an immutable integrator share (≤ 20%). |

### Accounting

- Per token, MasterChef-style `accPerShare` over `totalShares` (the tokens still locked).
- The credited amount is the growth of `dividend.withdrawnDividends(vault)`. It only grows when dividends are
  actually paid to the vault, so nothing is credited before the money arrives, and one token's dividends never pay
  another token's lockers.
- Only the holder can call `withdrawDividendsFor` (Clanker reverts `Unauthorized` for anyone else; checked on a fork).
- If Clanker's admin redirects the vault's dividends (`receiverOf`), nothing is credited. Locked tokens are never
  affected.
- Payouts are capped at the vault's balance, so per-lock rounding (≤ 1 wei) can't block a claim.

## Tests

```sh
forge test --mc ClankVaultTest                                              # unit + fuzz (mocks)
BASE_RPC_URL=https://mainnet.base.org forge test --mc ClankVaultForkTest -vv # live Clanker v5 on a Base fork
```

## Deploy

```sh
INTEGRATOR_RECIPIENT=0x... INTEGRATOR_SHARE=10000000 \
  forge script script/Deploy.s.sol --rpc-url base --account <keystore> --broadcast --verify
```

Then set `VAULT_BY_CHAIN` / `LAUNCHER_BY_CHAIN` in `frontend/src/contracts.ts` and push.

## Frontend

`frontend/`: Vite + React + wagmi. `npm run abis` regenerates `src/abis.ts` from `out/` after `forge build`.

## Base mainnet

| Contract | Address |
| --- | --- |
| ClankVault | [`0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC`](https://basescan.org/address/0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC) |
| ClankLauncher | [`0x89655050236898CFCE71Bd208e502fE1312404d8`](https://basescan.org/address/0x89655050236898CFCE71Bd208e502fE1312404d8) |

Deployed 2026-11-26 and verified on Sourcify (exact match). The launcher's platform share is 10% (`10_000_000`) to
`0x6bC8F35E84d8313ddD8897ddEc2bd1Cbc37Db2ce`. Neither contract has an owner.

Fork-test the deployed contracts: `FORK_VAULT=0xE3e9… FORK_LAUNCHER=0x8965… BASE_RPC_URL=https://mainnet.base.org forge test --mc ClankVaultForkTest`.

## Market

`ClankVaultMarket` sells locked positions for ETH. A seller lists a Clank Vault lock or a non-cancelable,
transferable Sablier Lockup stream (v2.0 / v3.0 / v4.0) at a fixed price. A buyer pays exactly that price and gets
the position. 10% of each sale goes to the treasury. The market has no owner, and its supported contracts are fixed
at deploy. To list a vault lock, first send it with `vault.transferLock(id, market.boxOf(you))`, which stops anyone
front-running the listing. Dividends a lock earns while it's listed go to the seller.

- Tests: `test/ClankVaultMarket.t.sol` (unit), `test/ClankVaultMarketFork.t.sol` (live vault, real Sablier streams).
- Deploy: `MARKET_TREASURY=0x... forge script script/DeployMarket.s.sol --rpc-url base --account <keystore> --broadcast`,
  then set `MARKET_BY_CHAIN` in `frontend/src/contracts.ts`.

Base mainnet: ClankVaultMarket [`0x5dd9516A9c1A760f79360E63e57167656D0C9fd0`](https://basescan.org/address/0x5dd9516A9c1A760f79360E63e57167656D0C9fd0)
(deployed 2026-12-02, Sourcify exact match). Fee recipient: `0x6bC8F35E84d8313ddD8897ddEc2bd1Cbc37Db2ce`.

## Loans

`ClankVaultLoans`: borrow ETH against a Clank Vault lock or a non-cancelable Sablier stream, peer to peer, with no
price feed and no liquidations. If the borrower doesn't repay by the deadline, the lender takes the collateral.
Locks of coins that pay dividends in ETH repay themselves (`collect`). 10% of interest goes to the treasury. Loans
are capped at 1 ETH each until 2027-03-02, then uncapped. No owner.

Base mainnet: ClankVaultLoans [`0x375331864DAadD64238E49749Dc500550A0F65ee`](https://basescan.org/address/0x375331864DAadD64238E49749Dc500550A0F65ee)
(deployed 2026-12-03, Sourcify exact match). Fee recipient: `0x6bC8F35E84d8313ddD8897ddEc2bd1Cbc37Db2ce`.

## Robinhood Chain

Clanker v5 is live on Robinhood Chain (4663), so the same contracts run there. `script/DeployRobinhood.s.sol`
deployed all four on 2026-12-04 from the same deployer at the same nonces, so the addresses match Base:

| Contract | Address |
| --- | --- |
| ClankVault | [`0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC`](https://robinhoodchain.blockscout.com/address/0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC) |
| ClankLauncher | [`0x89655050236898CFCE71Bd208e502fE1312404d8`](https://robinhoodchain.blockscout.com/address/0x89655050236898CFCE71Bd208e502fE1312404d8) |
| ClankVaultMarket | [`0x5dd9516A9c1A760f79360E63e57167656D0C9fd0`](https://robinhoodchain.blockscout.com/address/0x5dd9516A9c1A760f79360E63e57167656D0C9fd0) |
| ClankVaultLoans | [`0x375331864DAadD64238E49749Dc500550A0F65ee`](https://robinhoodchain.blockscout.com/address/0x375331864DAadD64238E49749Dc500550A0F65ee) |

Clanker v5 factory `0xcA111dcdd2cE924c3378d6514fDCbC46217bcA16`. Robinhood Chain only has Sablier Lockup v4.0
(`0x548129a58bC230549DF7F9e33f27E77F6779ff0f`), so the market and loans there take vault locks and v4.0 streams.
Same fees and treasury as Base; the loan cap lifts on 2027-03-04. All four are verified on Sourcify (exact match).

The site switches chains from the header (`?chain=robinhood`). Fork tests: `FORK_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --mc ForkTest`.

## Bankr Vault (Base)

`BankrVault` locks Bankr coins. Coins launched on the **Bankr Hook** pay their holders on three legs (the coin, the
pool's quote — WETH for most — and BNKR); the vault is the holder, claims its own rewards from the coin's
distributor and splits each asset pro rata over the locked supply (WETH paid out as ETH). **bankrbot** coins (Doppler,
Airlock integrator = Bankr) lock too, but pay holders nothing. Ownerless, no fee.

- Coin check: Bankr Hook = registered in Bankr's holder-rewards deployer (`0x91DD…F245`); bankrbot = Doppler
  Airlock (`0x660e…8D12`) integrator `0xF606…163e`. Anything else reverts `NotBankrCoin`.
- At deploy the vault calls `setClaimRestricted(true)` on Bankr's fee ledger, so only it can claim its rewards and
  every arrival is attributed to the right coin. Credits are measured from what arrives, per asset.
- `claim` pays the primary asset (the quote); `claimAll` / `claimMany` pay every asset. `syncPastBnkr` collects BNKR
  from a closed BNKR epoch.
- `BankrVaultMarket` / `BankrVaultLoans` are `ClankVaultMarket` / `ClankVaultLoans` pointed at it: same fees (10% of
  sales / interest), cap and flows; sales and loans pay every reward asset to the seller / borrower, and loans repay
  themselves from ETH rewards. They take Bankr Vault locks only.

Deploy: `TREASURY=0x… forge script script/DeployBankr.s.sol --rpc-url base --account <keystore> --broadcast`.
Tests: `forge test --mc BankrVaultTest` (mocks) and `BASE_RPC_URL=https://mainnet.base.org forge test --mc BankrVaultForkTest`
(live Bankr Hook coins with an open reward stream, and a bankrbot coin).
