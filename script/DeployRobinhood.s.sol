// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ClankVault} from "../src/ClankVault.sol";
import {ClankLauncher} from "../src/ClankLauncher.sol";
import {ClankVaultMarket, ISablierLockup} from "../src/ClankVaultMarket.sol";
import {ClankVaultLoans} from "../src/ClankVaultLoans.sol";
import {IClankerV5Factory} from "../src/IClankerV5.sol";

/// Deploys the whole Clank Vault set on Robinhood Chain (4663) in one go: ClankVault, ClankLauncher,
/// ClankVaultMarket and ClankVaultLoans, all ownerless. Same settings as Base.
///   TREASURY          platform fee recipient: launcher integrator fee, 10% of sales, 10% of loan interest (required).
///   INTEGRATOR_SHARE  launcher's share of the post-protocol tax, 1e8 = 100% (default 10_000_000 = 10%, as on Base).
/// Robinhood Chain has Sablier Lockup v4.0 only, so the market and loans accept v4.0 streams plus vault locks.
/// forge script script/DeployRobinhood.s.sol --rpc-url robinhood --account <keystore> --broadcast
contract DeployRobinhood is Script {
    IClankerV5Factory constant FACTORY = IClankerV5Factory(0xcA111dcdd2cE924c3378d6514fDCbC46217bcA16);
    ISablierLockup constant SABLIER_V4 = ISablierLockup(0x548129a58bC230549DF7F9e33f27E77F6779ff0f);

    function run()
        external
        returns (ClankVault vault, ClankLauncher launcher, ClankVaultMarket market, ClankVaultLoans loans)
    {
        require(block.chainid == 4663, "not Robinhood Chain");
        require(address(FACTORY).code.length > 0 && address(SABLIER_V4).code.length > 0, "missing dependency");
        address treasury = vm.envAddress("TREASURY");
        uint32 share = uint32(vm.envOr("INTEGRATOR_SHARE", uint256(10_000_000)));
        ISablierLockup none = ISablierLockup(address(0));

        vm.startBroadcast();
        vault = new ClankVault(FACTORY);
        launcher = new ClankLauncher(FACTORY, vault, treasury, share);
        market = new ClankVaultMarket(vault, none, none, SABLIER_V4, treasury);
        loans = new ClankVaultLoans(vault, none, none, SABLIER_V4, treasury);
        vm.stopBroadcast();

        console.log("ClankVault       ", address(vault));
        console.log("ClankLauncher    ", address(launcher));
        console.log("ClankVaultMarket ", address(market));
        console.log("ClankVaultLoans  ", address(loans));
    }
}
