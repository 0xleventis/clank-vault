// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BankrVault} from "../src/BankrVault.sol";
import {BankrVaultMarket} from "../src/BankrVaultMarket.sol";
import {BankrVaultLoans} from "../src/BankrVaultLoans.sol";
import {ISablierLockup} from "../src/ClankVaultMarket.sol";
import {IBankrFeeLedger, IDopplerAirlock, IHolderRewardsDeployer} from "../src/IBankr.sol";
import {
    BToken,
    BWETH,
    MockAirlock,
    MockHolderDeployer,
    MockHolderDistributor,
    MockLedger
} from "./mocks/BankrMocks.sol";

contract BankrVaultTest is Test {
    BWETH weth;
    BToken bnkr;
    BToken coin; // Hook coin, WETH quote
    BToken dop; // Doppler coin
    MockHolderDistributor dist;
    MockHolderDeployer deployer;
    MockAirlock airlock;
    MockLedger ledger;
    BankrVault vault;
    address constant BANKR = address(0xBA4C);
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    function setUp() public {
        weth = new BWETH();
        bnkr = new BToken("BNKR");
        coin = new BToken("COIN");
        dop = new BToken("DOP");
        deployer = new MockHolderDeployer();
        airlock = new MockAirlock();
        ledger = new MockLedger();
        dist = new MockHolderDistributor(address(coin), address(weth), address(bnkr));
        deployer.set(address(coin), address(dist));
        airlock.set(address(dop), BANKR);
        vault = new BankrVault(
            IHolderRewardsDeployer(address(deployer)),
            IDopplerAirlock(address(airlock)),
            BANKR,
            IBankrFeeLedger(address(ledger)),
            address(weth)
        );
        address[3] memory users = [alice, bob, carol];
        for (uint256 i; i < 3; ++i) {
            coin.transfer(users[i], 1e24);
            dop.transfer(users[i], 1e24);
            vm.deal(users[i], 100 ether);
        }
        vm.deal(address(this), 1000 ether);
    }

    // ------------------------------------------------------------------ registration

    function test_restrictsItsClaimPolicy() public view {
        assertTrue(ledger.claimRestricted(address(vault)));
    }

    function test_rejectsNonBankrCoins() public {
        BToken other = new BToken("X");
        other.transfer(alice, 1e18);
        vm.startPrank(alice);
        other.approve(address(vault), 1e18);
        vm.expectRevert(BankrVault.NotBankrCoin.selector);
        vault.lock(address(other), 1e18, alice, uint64(block.timestamp + 2 days), false);
        vm.stopPrank();

        airlock.set(address(other), address(0xBEEF)); // Doppler coin of another integrator
        assertEq(uint8(vault.kindOf(address(other))), 0);
        // a distributor that names a different token
        deployer.set(address(other), address(dist));
        assertEq(uint8(vault.kindOf(address(other))), 0);
    }

    function test_rejectsCoinThatExcludesTheVault() public {
        dist.setExcluded(address(vault), true);
        vm.startPrank(alice);
        coin.approve(address(vault), 1e18);
        vm.expectRevert(BankrVault.ExcludedFromRewards.selector);
        vault.lock(address(coin), 1e18, alice, uint64(block.timestamp + 2 days), false);
        vm.stopPrank();
    }

    function test_dopplerLocksWithoutRewards() public {
        uint256 id = _lock(alice, address(dop), 1e20, 3 days);
        assertEq(uint8(vault.kindOf(address(dop))), 2);
        assertEq(vault.claimable(id), 0);
        vm.prank(alice);
        vm.expectRevert(BankrVault.NothingToClaim.selector);
        vault.claimAll(id, alice);
        vm.prank(alice);
        vm.expectRevert(BankrVault.NothingToRelease.selector);
        vault.release(id, alice);
        vm.warp(block.timestamp + 3 days);
        vm.prank(alice);
        vault.release(id, alice);
        assertEq(dop.balanceOf(alice), 1e24);
    }

    // ------------------------------------------------------------------ three-asset rewards

    function test_threeAssetsSplitProRataAndEthPaysNative() public {
        uint256 a = _lock(alice, address(coin), 100e18, 30 days);
        uint256 b = _lock(bob, address(coin), 300e18, 30 days);
        _reward(4 ether, 400e18, 40e18);

        (address[] memory assets, uint256[] memory amts) = vault.claimableAll(a);
        assertEq(assets.length, 3);
        assertEq(_amountOf(assets, amts, address(weth)), 1 ether);
        assertEq(_amountOf(assets, amts, address(bnkr)), 100e18);
        assertEq(_amountOf(assets, amts, address(coin)), 10e18);
        assertEq(vault.claimable(a), 1 ether, "claimable = primary asset");

        uint256 e0 = alice.balance;
        uint256 c0 = coin.balanceOf(alice);
        vm.prank(alice);
        vault.claimAll(a, alice);
        assertEq(alice.balance - e0, 1 ether, "WETH paid as ETH");
        assertEq(weth.balanceOf(alice), 0);
        assertEq(bnkr.balanceOf(alice), 100e18);
        assertEq(coin.balanceOf(alice) - c0, 10e18);

        vm.prank(bob);
        vault.claimAll(b, bob);
        assertEq(bnkr.balanceOf(bob), 300e18);
        assertEq(coin.balanceOf(bob) - (1e24 - 300e18), 30e18);
        // Locked coins are untouched by reward payouts.
        assertEq(coin.balanceOf(address(vault)), 400e18);
    }

    function test_claimPaysPrimaryOnly() public {
        uint256 a = _lock(alice, address(coin), 100e18, 30 days);
        _reward(1 ether, 50e18, 0);
        uint256 e0 = alice.balance;
        vm.prank(alice);
        assertEq(vault.claim(a, alice), 1 ether);
        assertEq(alice.balance - e0, 1 ether);
        assertEq(bnkr.balanceOf(alice), 0, "BNKR stays for claimAll");
        (uint256 unclaimed,) = vault.rewardOf(a, address(bnkr));
        assertEq(unclaimed, 50e18);
    }

    function test_lateLockerGetsNoBackpay() public {
        uint256 a = _lock(alice, address(coin), 100e18, 30 days);
        _rewardUnsynced(1 ether, 0, 0); // owed at the distributor, not yet claimed by the vault
        uint256 b = _lock(bob, address(coin), 100e18, 30 days); // its lock syncs first
        assertEq(vault.claimable(a), 1 ether);
        assertEq(vault.claimable(b), 0);
        _reward(2 ether, 0, 0);
        assertEq(vault.claimable(a), 2 ether);
        assertEq(vault.claimable(b), 1 ether);
    }

    function test_releaseKeepsEarnedRewardsAndStopsEarning() public {
        uint256 a = _lock(alice, address(coin), 100e18, 1 days);
        uint256 b = _lock(bob, address(coin), 100e18, 30 days);
        _reward(2 ether, 0, 0);
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        vault.release(a, alice);
        _reward(1 ether, 0, 0); // all to bob now
        assertEq(vault.claimable(a), 1 ether);
        assertEq(vault.claimable(b), 2 ether);
    }

    function test_rewardsInTheLockedCoinNeverTouchLockedSupply() public {
        uint256 a = _lock(alice, address(coin), 100e18, 1 days);
        _reward(0, 0, 7e18);
        vm.warp(block.timestamp + 1 days);
        vm.startPrank(alice);
        vault.release(a, alice);
        vault.claimAll(a, alice);
        vm.stopPrank();
        assertEq(coin.balanceOf(alice), 1e24 + 7e18);
        assertEq(coin.balanceOf(address(vault)), 0);
    }

    // ------------------------------------------------------------------ robustness

    function test_brokenDistributorNeverBlocks() public {
        uint256 a = _lock(alice, address(coin), 100e18, 1 days);
        _rewardUnsynced(1 ether, 0, 0);
        dist.setBroken(true);
        _lock(bob, address(coin), 100e18, 30 days); // still works
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        vault.release(a, alice); // still works
        vm.prank(alice);
        vm.expectRevert(BankrVault.NothingToClaim.selector);
        vault.claimAll(a, alice);
        dist.setBroken(false);
        vault.sync(address(coin));
        // Arrived after alice released: credited to the remaining locker.
        assertEq(vault.claimable(a), 0);
    }

    function test_lowGasCannotSkipAPendingClaim() public {
        _lock(alice, address(coin), 100e18, 30 days);
        _rewardUnsynced(1 ether, 0, 0);
        vm.startPrank(bob);
        coin.approve(address(vault), 100e18);
        // Below SYNC_GAS while rewards are pending: refuses rather than letting bob share alice's rewards.
        (bool ok, bytes memory ret) = address(vault).call{gas: 1_500_000}(
            abi.encodeCall(BankrVault.lock, (address(coin), 100e18, bob, uint64(block.timestamp + 2 days), false))
        );
        vm.stopPrank();
        assertFalse(ok);
        assertEq(bytes4(ret), BankrVault.LowGas.selector);
    }

    function test_nativeQuotePaysEth() public {
        BToken coin2 = new BToken("C2");
        MockHolderDistributor d2 = new MockHolderDistributor(address(coin2), address(0), address(bnkr));
        deployer.set(address(coin2), address(d2));
        coin2.transfer(alice, 1e20);
        uint256 a = _lock(alice, address(coin2), 1e20, 30 days);
        (,, address quote, bool native,) = vault.poolOf(address(coin2));
        assertEq(quote, address(weth));
        assertTrue(native);
        (bool ok,) = address(d2).call{value: 1 ether}("");
        assertTrue(ok);
        d2.credit(1, address(vault), 1 ether);
        uint256 e0 = alice.balance;
        vm.prank(alice);
        vault.claimAll(a, alice);
        assertEq(alice.balance - e0, 1 ether);
    }

    function test_bnkrQuotedCoinCountsOnce() public {
        BToken coin3 = new BToken("C3");
        MockHolderDistributor d3 = new MockHolderDistributor(address(coin3), address(bnkr), address(bnkr));
        deployer.set(address(coin3), address(d3));
        coin3.transfer(alice, 1e20);
        uint256 a = _lock(alice, address(coin3), 1e20, 30 days);
        bnkr.transfer(address(d3), 30e18);
        d3.credit(1, address(vault), 10e18);
        d3.credit(2, address(vault), 20e18);
        vm.prank(alice);
        vault.claimAll(a, alice);
        assertEq(bnkr.balanceOf(alice), 30e18, "both legs, measured once");
        assertEq(bnkr.balanceOf(address(vault)), 0);
    }

    function test_pastBnkrEpochIsClaimable() public {
        uint256 a = _lock(alice, address(coin), 100e18, 30 days);
        bnkr.transfer(address(dist), 50e18);
        dist.credit(2, address(vault), 50e18);
        BToken bnkr2 = new BToken("BNKR2");
        dist.rotateBnkr(address(bnkr2), address(vault)); // the 50 stay in epoch 0
        bnkr2.transfer(address(dist), 5e18);
        dist.credit(2, address(vault), 5e18);

        vault.syncPastBnkr(address(coin), 0);
        vm.prank(alice);
        vault.claimAll(a, alice);
        assertEq(bnkr.balanceOf(alice), 50e18);
        assertEq(bnkr2.balanceOf(alice), 5e18);
    }

    function test_onlyOwnerMovesOrClaims() public {
        uint256 a = _lock(alice, address(coin), 100e18, 1 days);
        vm.startPrank(bob);
        vm.expectRevert(BankrVault.NotLockOwner.selector);
        vault.claimAll(a, bob);
        vm.expectRevert(BankrVault.NotLockOwner.selector);
        vault.claim(a, bob);
        vm.expectRevert(BankrVault.NotLockOwner.selector);
        vault.transferLock(a, bob);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(BankrVault.NotLockOwner.selector);
        vault.release(a, bob);
        vm.stopPrank();
    }

    function test_roundingNeverBlocksClaims() public {
        uint256 a = _lock(alice, address(coin), 3, 30 days);
        uint256 b = _lock(bob, address(coin), 7, 30 days);
        uint256 c = _lock(carol, address(coin), 11, 30 days);
        _reward(1 ether + 1, 1000e18 + 3, 0);
        vm.prank(alice);
        vault.claimAll(a, alice);
        vm.prank(bob);
        vault.claimAll(b, bob);
        vm.prank(carol);
        vault.claimAll(c, carol);
        assertLe(weth.balanceOf(address(vault)) + address(vault).balance, 3);
    }

    // ------------------------------------------------------------------ market and loans

    function test_marketSalePaysSellerEveryAsset() public {
        ISablierLockup none = ISablierLockup(address(0));
        address treasury = makeAddr("treasury");
        BankrVaultMarket market = new BankrVaultMarket(vault, none, none, none, treasury);
        uint256 a = _lock(alice, address(coin), 100e18, 30 days);
        vm.startPrank(alice);
        vault.transferLock(a, market.boxOf(alice));
        uint256 lid = market.list(address(vault), a, 1 ether);
        vm.stopPrank();
        _reward(2 ether, 20e18, 3e18);

        uint256 e0 = alice.balance;
        uint256 c0 = coin.balanceOf(alice);
        vm.prank(bob);
        market.buy{value: 1 ether, gas: 10_000_000}(lid);
        assertEq(vault.getLock(a).owner, bob);
        assertEq(alice.balance - e0, 0.9 ether + 2 ether);
        assertEq(bnkr.balanceOf(alice), 20e18);
        assertEq(coin.balanceOf(alice) - c0, 3e18);
        assertEq(treasury.balance, 0.1 ether);
        assertEq(bnkr.balanceOf(address(market)), 0);
    }

    function test_loanCollectsEthAndLeavesExtrasOnTheLock() public {
        ISablierLockup none = ISablierLockup(address(0));
        BankrVaultLoans loans = new BankrVaultLoans(vault, none, none, none, makeAddr("treasury"));
        uint256 a = _lock(alice, address(coin), 100e18, 60 days);
        vm.startPrank(alice);
        vault.transferLock(a, loans.boxOf(alice));
        uint256 id = loans.request(address(vault), a, 1 ether, 1.1 ether, 30 days);
        vm.stopPrank();
        vm.prank(bob);
        loans.fund{value: 1 ether}(id);
        _reward(0.5 ether, 10e18, 0);
        assertEq(loans.collect(id), 0.5 ether);
        (uint256 bnkrLeft,) = vault.rewardOf(a, address(bnkr));
        assertEq(bnkrLeft, 10e18, "BNKR stays with the lock");
        vm.prank(alice);
        loans.repay{value: 0.6 ether}(id);
        assertEq(vault.getLock(a).owner, alice);
        vm.prank(alice);
        vault.claimAll(a, alice);
        assertEq(bnkr.balanceOf(alice), 10e18);
    }

    // ------------------------------------------------------------------ helpers

    function _lock(address who, address token, uint256 amt, uint64 dur) internal returns (uint256 id) {
        vm.startPrank(who);
        IERC20(token).approve(address(vault), amt);
        id = vault.lock(token, amt, who, uint64(block.timestamp) + dur, false);
        vm.stopPrank();
    }

    function _rewardUnsynced(uint256 eth, uint256 bnkrAmt, uint256 coinAmt) internal {
        if (coinAmt != 0) {
            coin.transfer(address(dist), coinAmt);
            dist.credit(0, address(vault), coinAmt);
        }
        if (eth != 0) {
            weth.deposit{value: eth}();
            weth.transfer(address(dist), eth);
            dist.credit(1, address(vault), eth);
        }
        if (bnkrAmt != 0) {
            bnkr.transfer(address(dist), bnkrAmt);
            dist.credit(2, address(vault), bnkrAmt);
        }
    }

    function _reward(uint256 eth, uint256 bnkrAmt, uint256 coinAmt) internal {
        _rewardUnsynced(eth, bnkrAmt, coinAmt);
        vault.sync(address(coin));
    }

    function _amountOf(address[] memory assets, uint256[] memory amts, address a) internal pure returns (uint256) {
        for (uint256 i; i < assets.length; ++i) {
            if (assets[i] == a) return amts[i];
        }
        return 0;
    }
}
