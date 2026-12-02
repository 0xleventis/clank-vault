// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";

import {ClankVaultLoans} from "../src/ClankVaultLoans.sol";
import {ISablierLockup} from "../src/ClankVaultMarket.sol";
import {PoolKey} from "../src/IClankerV5.sol";
import {ClankVaultMarketForkTest} from "./ClankVaultMarketFork.t.sol";

/// Loans against real Base: a self-repaying loan paid off by real Clanker v5 trading dividends, the deployed vault's
/// live lock, and real Sablier v2.0 / v3.0 / v4.0 streams as collateral.
/// Run with: FORK_VAULT=0xE3e9... FORK_LAUNCHER=0x8965... BASE_RPC_URL=... forge test --mc ClankVaultLoansForkTest --mt forkLoans -vv
contract ClankVaultLoansForkTest is ClankVaultMarketForkTest {
    ClankVaultLoans loans;
    address loansTreasury = makeAddr("loans-treasury");

    function setUp() public override {
        super.setUp();
        loans = new ClankVaultLoans(vault, SABLIER_V2, SABLIER_V3, SABLIER_V4, loansTreasury);
    }

    function test_forkLoans_selfRepayingFromRealDividends() public {
        (, uint256 lockId, PoolKey memory key) = _launch("CVLOAN", alice, 10_000, false, 90 days);
        address box = loans.boxOf(alice);
        vm.prank(alice);
        vault.transferLock(lockId, box);
        vm.prank(alice);
        uint256 id = loans.request(address(vault), lockId, 0.05 ether, 0.06 ether, 30 days);
        assertTrue(loans.selfRepaying(id));
        uint256 a0 = alice.balance;
        vm.prank(bob);
        loans.fund{value: 0.05 ether}(id);
        assertEq(alice.balance - a0, 0.05 ether);

        vm.warp(block.timestamp + 60);
        _volume(key, 2);
        uint256 got = loans.collect(id);
        console.log("collected into the debt (wei)", got);
        assertGt(got, 0);
        for (uint256 i; i < 10 && loans.owed(id) > 0; ++i) {
            _volume(key, 2);
            loans.collect(id);
        }
        assertEq(loans.owed(id), 0, "paid off by its own dividends");
        assertEq(vault.getLock(lockId).owner, alice);
        assertEq(loansTreasury.balance, 0.001 ether, "10% of 0.01 interest");
        assertEq(address(loans).balance, 0);
    }

    function test_forkLoans_liveVaultLockRepaid() public {
        if (address(vault) != LIVE_VAULT || vault.lockCount() < 2) vm.skip(true);
        uint256 lockId = 1; // the treasury's lock that runs to 2027
        address owner = vault.getLock(lockId).owner;
        address box = loans.boxOf(owner);
        vm.prank(owner);
        vault.transferLock(lockId, box);
        vm.prank(owner);
        uint256 id = loans.request(address(vault), lockId, 0.1 ether, 0.11 ether, 14 days);
        uint256 o0 = owner.balance;
        vm.prank(bob);
        loans.fund{value: 0.1 ether}(id);
        assertGe(owner.balance - o0, 0.1 ether, "7702 wallet receives the principal");
        assertEq(loans.credits(owner), 0);
        vm.deal(owner, owner.balance + 1 ether);
        vm.prank(owner);
        loans.repay{value: 0.11 ether}(id);
        assertEq(vault.getLock(lockId).owner, owner);
    }

    function test_forkLoans_sablierV4Default() public {
        _sablierDefault(SABLIER_V4);
    }

    function test_forkLoans_sablierV3Default() public {
        _sablierDefault(SABLIER_V3);
    }

    function test_forkLoans_sablierV2Default() public {
        _sablierDefault(SABLIER_V2);
    }

    function _sablierDefault(ISablierLockup s) internal {
        (bool found, uint256 sid) = _findStream(s, false);
        if (!found) vm.skip(true);
        address owner = s.ownerOf(sid);
        console.log("stream", sid);
        vm.prank(owner);
        s.approve(address(loans), sid);
        vm.prank(owner);
        uint256 id = loans.request(address(s), sid, 0.1 ether, 0.11 ether, 7 days);
        vm.prank(bob);
        loans.fund{value: 0.1 ether}(id);
        vm.warp(block.timestamp + 8 days);
        vm.prank(bob);
        loans.claimDefault(id);
        assertEq(s.ownerOf(sid), bob, "lender holds the stream");
    }
}
