// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {BankrVault} from "../src/BankrVault.sol";
import {BankrVaultMarket} from "../src/BankrVaultMarket.sol";
import {BankrVaultLoans} from "../src/BankrVaultLoans.sol";
import {ISablierLockup} from "../src/ClankVaultMarket.sol";
import {IBankrFeeLedger, IDopplerAirlock, IHolderRewardsDeployer} from "../src/IBankr.sol";

/// Deploys Bankr Vault and its market and loans on Base, all ownerless.
///   TREASURY  receives 10% of sales and 10% of loan interest (required).
/// The market and loans take Bankr Vault locks only (Sablier streams stay on Clank Vault's market).
/// forge script script/DeployBankr.s.sol --rpc-url base --account <keystore> --broadcast
contract DeployBankr is Script {
    /// Bankr Hook holder-rewards deployer (factory 0x8cdE…792E's holderRewardsDeployer()).
    IHolderRewardsDeployer constant HOOK_REWARDS = IHolderRewardsDeployer(0x91DD41b8DFfAC2ca59FAD5Cd2bB8fa032189F245);
    /// Bankr's fee ledger (the factory's ledger()); its claim policy also governs every holder distributor.
    IBankrFeeLedger constant LEDGER = IBankrFeeLedger(0x7C836e937831Cd5931A1ACbB9117dF9714D7d1F7);
    /// Doppler's Airlock and Bankr's integrator address on it (every bankrbot launch).
    IDopplerAirlock constant AIRLOCK = IDopplerAirlock(0x660eAaEdEBc968f8f3694354FA8EC0b4c5Ba8D12);
    address constant BANKR_INTEGRATOR = 0xF60633D02690e2A15A54AB919925F3d038Df163e;
    address constant WETH = 0x4200000000000000000000000000000000000006;

    function run() external returns (BankrVault vault, BankrVaultMarket market, BankrVaultLoans loans) {
        require(block.chainid == 8453, "Base only");
        address treasury = vm.envAddress("TREASURY");
        ISablierLockup none = ISablierLockup(address(0));
        vm.startBroadcast();
        vault = new BankrVault(HOOK_REWARDS, AIRLOCK, BANKR_INTEGRATOR, LEDGER, WETH);
        market = new BankrVaultMarket(vault, none, none, none, treasury);
        loans = new BankrVaultLoans(vault, none, none, none, treasury);
        vm.stopBroadcast();
        console.log("BankrVault       ", address(vault));
        console.log("BankrVaultMarket ", address(market));
        console.log("BankrVaultLoans  ", address(loans));
    }
}
