// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @dev The parts of Bankr's launch suite (Bankr Hook / Launch SDK) and Doppler's Airlock that BankrVault uses.
///      Verified sources: Sourcify, Base 8453 (BnkrHolderLeg 0x0226…5991, factory 0x8cdE…792E).

/// @notice Per-coin holder rewards: holders earn by balance on three legs (0 the coin, 1 the pool's quote, 2 BNKR).
interface IHolderRewardsDistributor {
    function token() external view returns (address);
    function quote() external view returns (address);
    function assetOf(uint8 leg) external view returns (address);
    function earned(uint8 leg, address account) external view returns (uint256);
    function rewardExcluded(address account) external view returns (bool);
    function bnkrEpoch() external view returns (uint256 epoch, address next);
    function pastBnkr(uint256 epoch, address account)
        external
        view
        returns (address epochToken, uint256 owed, uint256 claimable);
    /// @dev Pays the caller every leg; reverts NothingToClaim when nothing was paid or poked.
    function claim() external returns (uint256[3] memory amounts);
    function claimPastBnkr(address account, uint256 epoch) external returns (uint256 amount);
}

interface IHolderRewardsDeployer {
    function distributorOfToken(address token) external view returns (address);
}

/// @notice Bankr's fee ledger. Its claim policy also governs every holder distributor.
interface IBankrFeeLedger {
    /// @dev Restricted: only the account (and operators it names) may settle, push or claim for it.
    function setClaimRestricted(bool restricted) external;
    function claimRestricted(address account) external view returns (bool);
}

/// @notice Doppler's Airlock: records each asset it launched and the integrator (Bankr for bankrbot launches).
interface IDopplerAirlock {
    function getAssetData(address asset)
        external
        view
        returns (
            address numeraire,
            address timelock,
            address governance,
            address liquidityMigrator,
            address poolInitializer,
            address pool,
            address migrationPool,
            uint256 numTokensToSell,
            uint256 totalSupply,
            address integrator
        );
}
