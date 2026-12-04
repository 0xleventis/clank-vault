// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";

import {ClankVaultMarket, ISablierLockup} from "../src/ClankVaultMarket.sol";
import {PoolKey} from "../src/IClankerV5.sol";
import {ClankVaultForkTest} from "./ClankVaultFork.t.sol";

interface INextStream {
    function nextStreamId() external view returns (uint256);
}

/// The market against real Base: a coin launched through the live Clanker v5 factory with real trading dividends,
/// the deployed vault's real locks, and real Sablier v2.0 / v3.0 / v4.0 streams.
/// Run with: FORK_VAULT=0xE3e9... FORK_LAUNCHER=0x8965... BASE_RPC_URL=... forge test --mc ClankVaultMarketForkTest --mt forkMarket -vv
contract ClankVaultMarketForkTest is ClankVaultForkTest {
    // Sablier Lockup per chain (set in setUp). Robinhood Chain only has v4.0; the others stay address(0).
    ISablierLockup SABLIER_V2;
    ISablierLockup SABLIER_V3;
    ISablierLockup SABLIER_V4;
    address constant LIVE_VAULT = 0xE3e934f3F2b22fCe0E2246Cd8D2Ab566EFf2AFbC; // Base

    ClankVaultMarket market;
    address marketTreasury = makeAddr("market-treasury");

    function setUp() public virtual override {
        super.setUp();
        if (block.chainid == 8453) {
            SABLIER_V2 = ISablierLockup(0xb5D78DD3276325f5FAF3106Cc4Acc56E28e0Fe3B);
            SABLIER_V3 = ISablierLockup(0xe261B366f231B12FCB58D6BbD71e57fAEE82431D);
            SABLIER_V4 = ISablierLockup(0xc19a09A66887017F603E5dF420ed3Cb9a5c07C0A);
        } else {
            SABLIER_V4 = ISablierLockup(0x548129a58bC230549DF7F9e33f27E77F6779ff0f); // Robinhood Chain
        }
        market = new ClankVaultMarket(vault, SABLIER_V2, SABLIER_V3, SABLIER_V4, marketTreasury);
    }

    /// A fresh coin's lock earns real dividends while listed; the seller gets them plus 90% of the price.
    function test_forkMarket_saleWithRealDividends() public {
        (, uint256 lockId, PoolKey memory key) = _launch("CVMKT", alice, 10_000, false, 90 days);
        address box = market.boxOf(alice);
        vm.prank(alice);
        vault.transferLock(lockId, box);
        vm.prank(alice);
        uint256 id = market.list(address(vault), lockId, 0.2 ether);

        vm.warp(block.timestamp + 60);
        _volume(key, 2);
        uint256 pending = vault.claimable(lockId);
        console.log("dividends earned while listed (wei)", pending);
        assertGt(pending, 0);

        uint256 a0 = alice.balance;
        vm.prank(bob);
        market.buy{value: 0.2 ether}(id);
        assertEq(vault.getLock(lockId).owner, bob);
        assertEq(alice.balance - a0, 0.18 ether + pending, "90% + listing-period dividends");
        assertEq(marketTreasury.balance, 0.02 ether);
        assertEq(vault.claimable(lockId), 0, "buyer starts clean");
        assertEq(address(market).balance, 0);

        _volume(key, 1);
        assertGt(vault.claimable(lockId), 0, "now earning for the buyer");
    }

    /// The deployed vault's lock #0 (owned by the 7702-delegated treasury) sells through the market.
    function test_forkMarket_saleOfLiveVaultLock() public {
        if (address(vault) != LIVE_VAULT || vault.lockCount() == 0) vm.skip(true);
        uint256 lockId = 0;
        address owner = vault.getLock(lockId).owner;
        console.log("live lock #0 owner", owner);
        address box = market.boxOf(owner);
        vm.prank(owner);
        vault.transferLock(lockId, box);
        vm.prank(owner);
        uint256 id = market.list(address(vault), lockId, 1 ether);

        uint256 o0 = owner.balance;
        vm.prank(bob);
        market.buy{value: 1 ether}(id);
        assertEq(vault.getLock(lockId).owner, bob);
        uint256 direct = owner.balance - o0;
        console.log("seller paid directly (wei)", direct);
        console.log("seller credited (wei)", market.credits(owner));
        assertGe(direct, 0.9 ether, "smart wallet accepts the capped-gas payout");
        assertEq(market.credits(owner), 0);
        assertEq(marketTreasury.balance, 0.1 ether);
    }

    function test_forkMarket_sablierV4Sale() public {
        _sablierSale(SABLIER_V4);
    }

    function test_forkMarket_sablierV3Sale() public {
        _sablierSale(SABLIER_V3);
    }

    function test_forkMarket_sablierV2Sale() public {
        _sablierSale(SABLIER_V2);
    }

    function test_forkMarket_sablierRejectsCancelable() public {
        ISablierLockup[3] memory all = [SABLIER_V4, SABLIER_V3, SABLIER_V2];
        for (uint256 v; v < 3; ++v) {
            if (address(all[v]) == address(0)) continue;
            (bool found, uint256 sid) = _findStream(all[v], true);
            if (!found) continue;
            address owner = all[v].ownerOf(sid);
            vm.prank(owner);
            all[v].approve(address(market), sid);
            vm.prank(owner);
            vm.expectRevert(ClankVaultMarket.StreamNotEligible.selector);
            market.list(address(all[v]), sid, 1 ether);
            console.log("rejected cancelable stream", sid);
            return;
        }
        vm.skip(true);
    }

    /// Lists a real non-cancelable stream, sells it, and checks the buyer holds it and the seller was paid.
    function _sablierSale(ISablierLockup s) internal {
        (bool found, uint256 sid) = _findStream(s, false);
        if (!found) {
            console.log("no eligible stream found in scan");
            vm.skip(true);
        }
        address owner = s.ownerOf(sid);
        console.log("stream", sid);
        vm.prank(owner);
        s.approve(address(market), sid);
        vm.prank(owner);
        uint256 id = market.list(address(s), sid, 0.1 ether);
        assertEq(s.ownerOf(sid), address(market));

        uint256 o0 = owner.balance;
        vm.prank(bob);
        market.buy{value: 0.1 ether}(id);
        assertEq(s.ownerOf(sid), bob, "buyer holds the stream NFT");
        assertEq(owner.balance - o0 + market.credits(owner), 0.09 ether);
    }

    /// Finds a live (not depleted, holds tokens), transferable stream with the given cancelability, owned by an
    /// address without code. Scans the newest 150 streams, then the oldest 150.
    function _findStream(ISablierLockup s, bool cancelable) internal view returns (bool, uint256) {
        if (address(s) == address(0)) return (false, 0); // that Sablier version isn't on this chain
        uint256 next = INextStream(address(s)).nextStreamId();
        for (uint256 i; i < 300; ++i) {
            uint256 id = i < 150 ? next - 1 - i : i - 149;
            if (id == 0 || id >= next) continue;
            if (_eligible(s, id, cancelable)) return (true, id);
        }
        return (false, 0);
    }

    function _eligible(ISablierLockup s, uint256 id, bool cancelable) internal view returns (bool) {
        if (!s.isStream(id) || s.isDepleted(id)) return false;
        if (s.isCancelable(id) != cancelable || !s.isTransferable(id)) return false;
        if (s.getDepositedAmount(id) <= s.getWithdrawnAmount(id) + s.getRefundedAmount(id)) return false;
        try s.ownerOf(id) returns (address o) {
            return o.code.length == 0;
        } catch {
            return false;
        }
    }
}
