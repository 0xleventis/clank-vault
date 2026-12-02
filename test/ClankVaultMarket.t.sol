// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ClankVault} from "../src/ClankVault.sol";
import {ClankVaultMarket, ISablierLockup} from "../src/ClankVaultMarket.sol";
import {IClankerV5Factory} from "../src/IClankerV5.sol";
import {MockWETH, MockToken, MockDividend, MockFactory} from "./ClankVault.t.sol";
import {MockDividendErc20, MockSablier, FreezableToken} from "./mocks/MarketMocks.sol";

/// A seller contract that burns all gas it's sent with ETH (tries to block purchases).
contract GasBurner {
    function withdrawFrom(ClankVaultMarket m) external {
        m.withdraw();
    }

    receive() external payable {
        if (gasleft() < 100_000) {
            while (true) {}
        }
    }
}

contract ClankVaultMarketTest is Test {
    MockWETH weth;
    MockFactory factory;
    ClankVault vault;
    MockToken token; // pays dividends in ETH
    MockDividend div;
    MockToken token2; // pays dividends in an ERC-20
    MockDividendErc20 div2;
    MockSablier sab;
    MockSablier sabOther; // not supported by the market
    ClankVaultMarket market;

    address treasury = makeAddr("treasury");
    address alice = makeAddr("alice"); // seller
    address bob = makeAddr("bob"); // buyer
    address carol = makeAddr("carol"); // third party

    function setUp() public {
        weth = new MockWETH();
        factory = new MockFactory();
        vault = new ClankVault(IClankerV5Factory(address(factory)));
        token = new MockToken("TKN");
        div = new MockDividend(weth, address(token));
        factory.set(address(token), address(div));
        token2 = new MockToken("TK2");
        div2 = new MockDividendErc20(weth, address(token2));
        factory.set(address(token2), address(div2));
        sab = new MockSablier();
        sabOther = new MockSablier();
        market = new ClankVaultMarket(
            vault, ISablierLockup(address(0)), ISablierLockup(address(0)), ISablierLockup(address(sab)), treasury
        );

        address[3] memory users = [alice, bob, carol];
        for (uint256 i; i < 3; ++i) {
            token.transfer(users[i], 1e27);
            token2.transfer(users[i], 1e27);
            vm.startPrank(users[i]);
            token.approve(address(vault), type(uint256).max);
            token2.approve(address(vault), type(uint256).max);
            token.approve(address(sab), type(uint256).max);
            token.approve(address(sabOther), type(uint256).max);
            vm.stopPrank();
            vm.deal(users[i], 100 ether);
        }
        vm.deal(address(this), 1e30);
    }

    // ------------------------------------------------------------------ helpers

    function _lock(address who, MockToken t, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return vault.lock(address(t), amount, who, uint64(block.timestamp) + 60 days, false);
    }

    function _toBox(address who, uint256 lockId) internal {
        address box = market.boxOf(who);
        vm.prank(who);
        vault.transferLock(lockId, box);
    }

    function _listLock(address who, uint256 lockId, uint256 price) internal returns (uint256) {
        _toBox(who, lockId);
        vm.prank(who);
        return market.list(address(vault), lockId, price);
    }

    function _stream(address who, bool cancelable, bool transferable) internal returns (uint256 id) {
        vm.prank(who);
        id = sab.create(who, IERC20(address(token)), 1000e18, cancelable, transferable);
        vm.prank(who);
        sab.approve(address(market), id);
    }

    // ------------------------------------------------------------------ vault locks

    function test_sellVaultLock_paysSellerAndFee() public {
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id = _listLock(alice, lockId, 2 ether);
        assertEq(vault.getLock(lockId).owner, address(market));
        assertEq(market.openCount(), 1);

        uint256 a0 = alice.balance;
        vm.prank(bob);
        market.buy{value: 2 ether}(id);

        assertEq(vault.getLock(lockId).owner, bob, "buyer owns the lock");
        assertEq(alice.balance - a0, 1.8 ether, "seller gets 90%");
        assertEq(treasury.balance, 0.2 ether, "10% fee");
        assertEq(market.openCount(), 0);
        ClankVaultMarket.Listing memory l = market.getListing(id);
        assertEq(uint8(l.status), uint8(ClankVaultMarket.Status.Sold));
        assertEq(l.buyer, bob);
        assertEq(address(market).balance, 0);
    }

    function test_buyRequiresExactPrice() public {
        uint256 id = _listLock(alice, _lock(alice, token, 100e18), 2 ether);
        vm.startPrank(bob);
        vm.expectRevert(ClankVaultMarket.WrongAmount.selector);
        market.buy{value: 1 ether}(id);
        vm.expectRevert(ClankVaultMarket.WrongAmount.selector);
        market.buy{value: 3 ether}(id);
        vm.stopPrank();
    }

    function test_priceChangeMakesPendingBuyRevert() public {
        uint256 id = _listLock(alice, _lock(alice, token, 100e18), 2 ether);
        vm.prank(alice);
        market.setPrice(id, 3 ether); // lands before the buyer's transaction
        vm.prank(bob);
        vm.expectRevert(ClankVaultMarket.WrongAmount.selector);
        market.buy{value: 2 ether}(id);
        vm.prank(bob);
        market.buy{value: 3 ether}(id);
        assertEq(treasury.balance, 0.3 ether);
    }

    function test_onlySellerSetsPriceAndCancels() public {
        uint256 id = _listLock(alice, _lock(alice, token, 100e18), 2 ether);
        vm.startPrank(bob);
        vm.expectRevert(ClankVaultMarket.NotSeller.selector);
        market.setPrice(id, 1 wei);
        vm.expectRevert(ClankVaultMarket.NotSeller.selector);
        market.cancel(id);
        vm.stopPrank();
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.ZeroPrice.selector);
        market.setPrice(id, 0);
    }

    function test_dividendsBeforeAndDuringListingGoToSeller() public {
        uint256 lockId = _lock(alice, token, 100e18);
        div.credit{value: 1 ether}(address(vault)); // earned before listing
        uint256 a0 = alice.balance;
        uint256 id = _listLock(alice, lockId, 2 ether);
        assertEq(alice.balance - a0, 1 ether, "pre-listing dividends paid on listing");

        div.credit{value: 0.5 ether}(address(vault)); // earned while listed
        vm.prank(bob);
        market.buy{value: 2 ether}(id);
        assertEq(alice.balance - a0, 1 ether + 0.5 ether + 1.8 ether);
        assertEq(vault.claimable(lockId), 0, "buyer starts clean");
        assertEq(address(market).balance, 0);
    }

    function test_erc20DividendsGoToSellerToo() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        uint256 id = _listLock(alice, lockId, 1 ether);
        div2.credit(address(vault), 40e18);
        vm.prank(bob);
        market.buy{value: 1 ether}(id);
        assertEq(div2.reward().balanceOf(alice), 40e18);
        assertEq(div2.reward().balanceOf(address(market)), 0);
    }

    function test_cancelReturnsLockWithItsDividends() public {
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id = _listLock(alice, lockId, 1 ether);
        div.credit{value: 0.3 ether}(address(vault));
        vm.prank(alice);
        market.cancel(id);
        assertEq(vault.getLock(lockId).owner, alice);
        assertEq(vault.claimable(lockId), 0.3 ether, "still attached; alice claims as usual");
        vm.prank(bob);
        vm.expectRevert(ClankVaultMarket.NotOpen.selector);
        market.buy{value: 1 ether}(id);
    }

    function test_cannotListSomeoneElsesBoxedLock() public {
        uint256 lockId = _lock(alice, token, 100e18);
        _toBox(alice, lockId);
        vm.prank(bob); // front-runner
        vm.expectRevert(ClankVault.NotLockOwner.selector);
        market.list(address(vault), lockId, 1 wei);
    }

    function test_cannotListLockNotInBox() public {
        uint256 lockId = _lock(alice, token, 100e18);
        vm.prank(alice);
        vm.expectRevert(ClankVault.NotLockOwner.selector);
        market.list(address(vault), lockId, 1 ether);
    }

    function test_rescueFromBox() public {
        uint256 lockId = _lock(alice, token, 100e18);
        _toBox(alice, lockId);
        vm.prank(bob);
        vm.expectRevert(ClankVault.NotLockOwner.selector);
        market.rescueFromBox(lockId);
        vm.prank(alice);
        market.rescueFromBox(lockId);
        assertEq(vault.getLock(lockId).owner, alice);
    }

    function test_relistAfterCancel() public {
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id1 = _listLock(alice, lockId, 1 ether);
        vm.prank(alice);
        market.cancel(id1);
        uint256 id2 = _listLock(alice, lockId, 0.5 ether);
        vm.prank(bob);
        market.buy{value: 0.5 ether}(id2);
        assertEq(vault.getLock(lockId).owner, bob);
    }

    function test_zeroPriceAndUnsupportedRevert() public {
        uint256 lockId = _lock(alice, token, 100e18);
        _toBox(alice, lockId);
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.ZeroPrice.selector);
        market.list(address(vault), lockId, 0);

        vm.prank(alice);
        uint256 sid = sabOther.create(alice, IERC20(address(token)), 10e18, false, true);
        vm.prank(alice);
        sabOther.approve(address(market), sid);
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.UnsupportedCollection.selector);
        market.list(address(sabOther), sid, 1 ether);
    }

    // ------------------------------------------------------------------ griefing

    function test_gasBurningSellerCannotBlockPurchase() public {
        GasBurner seller = new GasBurner();
        vm.prank(alice);
        uint256 lockId = vault.lock(address(token), 100e18, address(seller), uint64(block.timestamp) + 60 days, false);
        uint256 id = _listLock(address(seller), lockId, 1 ether);
        div.credit{value: 0.2 ether}(address(vault)); // dividends to forward on sale

        vm.prank(bob);
        market.buy{value: 1 ether}(id); // must not revert
        assertEq(vault.getLock(lockId).owner, bob);
        assertEq(market.credits(address(seller)), 0.9 ether + 0.2 ether, "seller credited instead");

        uint256 before = address(seller).balance;
        seller.withdrawFrom(market);
        assertEq(address(seller).balance - before, 1.1 ether);
        vm.expectRevert(ClankVaultMarket.NothingToWithdraw.selector);
        seller.withdrawFrom(market);
    }

    // ------------------------------------------------------------------ Sablier

    function test_sablierSale() public {
        uint256 sid = _stream(alice, false, true);
        vm.prank(alice);
        uint256 id = market.list(address(sab), sid, 1 ether);
        assertEq(sab.ownerOf(sid), address(market));
        vm.prank(bob);
        market.buy{value: 1 ether}(id);
        assertEq(sab.ownerOf(sid), bob);
        assertEq(treasury.balance, 0.1 ether);
    }

    function test_sablierCancelReturnsNft() public {
        uint256 sid = _stream(alice, false, true);
        vm.prank(alice);
        uint256 id = market.list(address(sab), sid, 1 ether);
        vm.prank(alice);
        market.cancel(id);
        assertEq(sab.ownerOf(sid), alice);
    }

    function test_sablierRejectsCancelable() public {
        uint256 sid = _stream(alice, true, true);
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.StreamNotEligible.selector);
        market.list(address(sab), sid, 1 ether);
    }

    function test_sablierRejectsNonTransferable() public {
        uint256 sid = _stream(alice, false, false);
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.StreamNotEligible.selector);
        market.list(address(sab), sid, 1 ether);
    }

    function test_sablierRejectsDepleted() public {
        uint256 sid = _stream(alice, false, true);
        sab.withdraw(sid, 1000e18);
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.StreamNotEligible.selector);
        market.list(address(sab), sid, 1 ether);
    }

    function test_sablierOnlyOwnerCanList() public {
        uint256 sid = _stream(alice, false, true);
        vm.prank(bob);
        vm.expectRevert();
        market.list(address(sab), sid, 1 ether);
    }

    function test_sablierTokensWithdrawnWhileListedGoWithTheNft() public {
        uint256 sid = _stream(alice, false, true);
        sab.withdraw(sid, 100e18); // before listing, these are the seller's
        vm.prank(alice);
        uint256 id = market.list(address(sab), sid, 1 ether);
        vm.prank(carol);
        sab.withdraw(sid, 300e18); // anyone can push streamed tokens to the holder (the market)
        assertEq(token.balanceOf(address(market)), 300e18);

        uint256 b0 = token.balanceOf(bob);
        vm.prank(bob);
        market.buy{value: 1 ether}(id);
        assertEq(sab.ownerOf(sid), bob);
        assertEq(token.balanceOf(bob) - b0, 300e18);
        assertEq(token.balanceOf(address(market)), 0);
    }

    function test_sablierTwoStreamsSameTokenKeptApart() public {
        uint256 s1 = _stream(alice, false, true);
        uint256 s2 = _stream(carol, false, true);
        vm.prank(alice);
        uint256 id1 = market.list(address(sab), s1, 1 ether);
        vm.prank(carol);
        uint256 id2 = market.list(address(sab), s2, 1 ether);
        sab.withdraw(s1, 10e18);
        sab.withdraw(s2, 70e18);
        uint256 c0 = token.balanceOf(carol);
        vm.prank(carol);
        market.cancel(id2);
        assertEq(token.balanceOf(carol) - c0, 70e18);
        uint256 b0 = token.balanceOf(bob);
        vm.prank(bob);
        market.buy{value: 1 ether}(id1);
        assertEq(token.balanceOf(bob) - b0, 10e18);
    }

    // ------------------------------------------------------------------ views

    function test_openListingsTrack() public {
        uint256 a = _listLock(alice, _lock(alice, token2, 1e18), 1 ether);
        uint256 b = _listLock(alice, _lock(alice, token2, 1e18), 1 ether);
        uint256 c = _listLock(alice, _lock(alice, token2, 1e18), 1 ether);
        vm.prank(bob);
        market.buy{value: 1 ether}(a);
        vm.prank(alice);
        market.cancel(c);
        uint256[] memory ids = market.openListings(0, 10);
        assertEq(ids.length, 1);
        assertEq(ids[0], b);
        assertEq(market.listingCount(), 3);
        assertEq(market.openListings(5, 10).length, 0);
    }

    // ------------------------------------------------------------------ security review fixes

    function test_emptyLockCannotBeListed() public {
        vm.prank(alice);
        uint256 lockId = vault.lock(address(token), 100e18, alice, uint64(block.timestamp) + 1 days, false);
        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        vault.release(lockId, alice); // everything withdrawn: an empty lock
        _toBox(alice, lockId);
        vm.prank(alice);
        vm.expectRevert(ClankVaultMarket.EmptyLock.selector);
        market.list(address(vault), lockId, 1 ether);
    }

    function test_brokenDividendContractCannotBlockSale() public {
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id = _listLock(alice, lockId, 1 ether);
        div.credit{value: 0.4 ether}(address(vault));
        div.setFail(true); // the coin's dividend contract starts reverting
        vm.prank(bob);
        market.buy{value: 1 ether}(id); // still sells
        assertEq(vault.getLock(lockId).owner, bob);
        assertEq(treasury.balance, 0.1 ether);
    }

    function test_rewardTokenThatWontTransferCannotBlockSale() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        uint256 id = _listLock(alice, lockId, 1 ether);
        div2.credit(address(vault), 25e18);
        div2.reward().freeze(address(market), true); // the market can't forward reward tokens
        vm.prank(bob);
        market.buy{value: 1 ether}(id);
        assertEq(vault.getLock(lockId).owner, bob, "sale went through");
        assertEq(vault.claimable(lockId), 25e18, "claim rolled back: dividends stayed on the lock");
        assertEq(div2.reward().balanceOf(address(market)), 0, "nothing stuck in the market");
    }

    function test_frozenStreamTokenCannotTrapNft() public {
        FreezableToken ft = new FreezableToken("FRZ");
        ft.transfer(alice, 1000e18);
        vm.startPrank(alice);
        ft.approve(address(sab), type(uint256).max);
        uint256 sid = sab.create(alice, IERC20(address(ft)), 1000e18, false, true);
        sab.approve(address(market), sid);
        uint256 id = market.list(address(sab), sid, 1 ether);
        vm.stopPrank();
        sab.withdraw(sid, 200e18); // tokens pushed to the market while listed
        ft.freeze(address(market), true); // then the token blocks the market

        vm.prank(bob);
        market.buy{value: 1 ether}(id); // must not trap the NFT
        assertEq(sab.ownerOf(sid), bob);
        assertEq(market.tokenCredits(bob, address(ft)), 200e18, "tokens credited instead");

        ft.freeze(address(market), false);
        vm.prank(bob);
        market.withdrawTokens(IERC20(address(ft)));
        assertEq(ft.balanceOf(bob), 200e18);
        vm.prank(bob);
        vm.expectRevert(ClankVaultMarket.NothingToWithdraw.selector);
        market.withdrawTokens(IERC20(address(ft)));
    }

    function test_frozenStreamTokenCannotBlockCancel() public {
        FreezableToken ft = new FreezableToken("FRZ");
        ft.transfer(alice, 1000e18);
        vm.startPrank(alice);
        ft.approve(address(sab), type(uint256).max);
        uint256 sid = sab.create(alice, IERC20(address(ft)), 1000e18, false, true);
        sab.approve(address(market), sid);
        uint256 id = market.list(address(sab), sid, 1 ether);
        vm.stopPrank();
        sab.withdraw(sid, 50e18);
        ft.freeze(address(market), true);
        vm.prank(alice);
        market.cancel(id);
        assertEq(sab.ownerOf(sid), alice);
        assertEq(market.tokenCredits(alice, address(ft)), 50e18);
    }

    function test_starvedGasCannotSlipDividendsToBuyer() public {
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id = _listLock(alice, lockId, 1 ether);
        div.credit{value: 0.5 ether}(address(vault));
        vm.prank(bob);
        (bool ok,) = address(market).call{value: 1 ether, gas: 300_000}(abi.encodeCall(market.buy, (id)));
        assertFalse(ok, "low-gas purchase refused");
        assertEq(vault.getLock(lockId).owner, address(market), "still listed");
        uint256 a0 = alice.balance;
        vm.prank(bob);
        market.buy{value: 1 ether}(id);
        assertEq(alice.balance - a0, 0.5 ether + 0.9 ether, "seller got the dividends");
    }

    function test_claimAndForwardOnlyCallableBySelf() public {
        uint256 lockId = _lock(alice, token, 100e18);
        vm.prank(bob);
        vm.expectRevert(ClankVaultMarket.NotSelf.selector);
        market.claimAndForward(lockId, bob);
    }

    // ------------------------------------------------------------------ fuzz

    function testFuzz_saleSplitsExactly(uint96 priceSeed, uint96 dividendSeed) public {
        uint256 price = bound(priceSeed, 1, 50 ether);
        uint256 dividends = bound(dividendSeed, 0, 10 ether);
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id = _listLock(alice, lockId, price);
        if (dividends > 0) div.credit{value: dividends}(address(vault));
        uint256 a0 = alice.balance;
        uint256 b0 = bob.balance;
        vm.prank(bob);
        market.buy{value: price}(id);
        uint256 fee = (price * 1_000) / 10_000;
        assertEq(b0 - bob.balance, price);
        assertEq(treasury.balance, fee);
        assertEq(alice.balance - a0, price - fee + dividends);
        assertEq(address(market).balance, 0);
    }
}
