// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ClankVault} from "../src/ClankVault.sol";
import {ClankLauncher} from "../src/ClankLauncher.sol";
import {IClankerV5Factory} from "../src/IClankerV5.sol";

/// Deploys ClankVault (ownerless) and ClankLauncher on Base.
///   INTEGRATOR_RECIPIENT  platform fee recipient (address(0) = no platform cut). Must be an EOA or a contract that
///                         Clanker accepts as integrator; fork-test a Safe first.
///   INTEGRATOR_SHARE      share of the post-protocol tax, 1e8 = 100%, max 20_000_000 (20%).
/// forge script script/Deploy.s.sol --rpc-url base --account <keystore> --broadcast --verify
contract Deploy is Script {
    address constant FACTORY = 0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0;

    function run() external returns (ClankVault vault, ClankLauncher launcher) {
        address recipient = vm.envOr("INTEGRATOR_RECIPIENT", address(0));
        uint32 share = uint32(vm.envOr("INTEGRATOR_SHARE", uint256(0)));
        vm.startBroadcast();
        vault = new ClankVault(IClankerV5Factory(FACTORY));
        launcher = new ClankLauncher(IClankerV5Factory(FACTORY), vault, recipient, share);
        vm.stopBroadcast();
        console.log("ClankVault   ", address(vault));
        console.log("ClankLauncher", address(launcher));
    }
}
