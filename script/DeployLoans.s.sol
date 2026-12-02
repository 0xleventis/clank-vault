// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ClankVault} from "../src/ClankVault.sol";
import {ClankVaultLoans} from "../src/ClankVaultLoans.sol";
import {ISablierLockup} from "../src/ClankVaultMarket.sol";

/// Deploys ClankVaultLoans (ownerless) on Base, pointed at the live vault and Sablier Lockup v2.0 / v3.0 / v4.0.
///   LOANS_TREASURY  receives 10% of loan interest (required).
/// forge script script/DeployLoans.s.sol --rpc-url base --account <keystore> --broadcast
contract DeployLoans is Script {
    ClankVault constant VAULT = ClankVault(payable(0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC));
    ISablierLockup constant SABLIER_V2 = ISablierLockup(0xb5D78DD3276325f5FAF3106Cc4Acc56E28e0Fe3B);
    ISablierLockup constant SABLIER_V3 = ISablierLockup(0xe261B366f231B12FCB58D6BbD71e57fAEE82431D);
    ISablierLockup constant SABLIER_V4 = ISablierLockup(0xc19a09A66887017F603E5dF420ed3Cb9a5c07C0A);

    function run() external returns (ClankVaultLoans loans) {
        address treasury = vm.envAddress("LOANS_TREASURY");
        require(address(VAULT).code.length > 0, "vault not on this chain");
        vm.startBroadcast();
        loans = new ClankVaultLoans(VAULT, SABLIER_V2, SABLIER_V3, SABLIER_V4, treasury);
        vm.stopBroadcast();
        console.log("ClankVaultLoans", address(loans));
    }
}
