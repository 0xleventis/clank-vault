// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BankrVault} from "../src/BankrVault.sol";
import {BankrVaultMarket} from "../src/BankrVaultMarket.sol";
import {BankrVaultLoans} from "../src/BankrVaultLoans.sol";
import {ISablierLockup} from "../src/ClankVaultMarket.sol";
import {
    IBankrFeeLedger,
    IDopplerAirlock,
    IHolderRewardsDeployer,
    IHolderRewardsDistributor
} from "../src/IBankr.sol";

/// BankrVault against real Base: live Bankr Hook coins with an open holder-reward stream, and a bankrbot Doppler coin.
/// Run with: BASE_RPC_URL=https://mainnet.base.org forge test --mc BankrVaultForkTest -vv
contract BankrVaultForkTest is Test {
    IHolderRewardsDeployer constant HOOK_REWARDS = IHolderRewardsDeployer(0x91DD41b8DFfAC2ca59FAD5Cd2bB8fa032189F245);
    IDopplerAirlock constant AIRLOCK = IDopplerAirlock(0x660eAaEdEBc968f8f3694354FA8EC0b4c5Ba8D12);
    address constant BANKR_INTEGRATOR = 0xF60633D02690e2A15A54AB919925F3d038Df163e;
    IBankrFeeLedger constant LEDGER = IBankrFeeLedger(0x7C836e937831Cd5931A1ACbB9117dF9714D7d1F7);
    address constant WETH = 0x4200000000000000000000000000000000000006;
    address constant POOL_MANAGER = 0x498581fF718922c3f8e6A244956aF099B2652b2b;
    address constant BNKR = 0x22aF33FE49fD1Fa80c7149773dDe5890D3c76F3b;

    // Bankr Hook coins (WETH quote) whose holder streams were open when this test was written, and holders of them.
    address constant HOOK_A = 0x64049eD0b53D05a80f9EA85a0b558DF2476Aba5e;
    address constant HOOK_B = 0xF51f46CA1Bf19DD76770B3e7816e05Cb8190ba5E;
    // A bankrbot Doppler coin.
    address constant DOPPLER = 0xbB3c5D6FbEF45F74fF685cF1BFBa26C81Fb63bA3;

    BankrVault vault;
    BankrVaultMarket market;
    BankrVaultLoans loans;
    address treasury = makeAddr("bv-treasury");
    address alice = makeAddr("bv-alice");
    address bob = makeAddr("bv-bob");
    address lender = makeAddr("bv-lender");

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        vault = new BankrVault(HOOK_REWARDS, AIRLOCK, BANKR_INTEGRATOR, LEDGER, WETH);
        ISablierLockup none = ISablierLockup(address(0));
        market = new BankrVaultMarket(vault, none, none, none, treasury);
        loans = new BankrVaultLoans(vault, none, none, none, treasury);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(lender, 10 ether);
    }

    // ------------------------------------------------------------------ registration

    function test_forkBankr_claimsAreRestricted() public view {
        assertTrue(LEDGER.claimRestricted(address(vault)), "only the vault may claim for itself");
    }

    function test_forkBankr_classifiesCoins() public {
        assertEq(uint8(vault.kindOf(HOOK_A)), uint8(BankrVault.Kind.Hook));
        assertEq(uint8(vault.kindOf(DOPPLER)), uint8(BankrVault.Kind.Doppler));
        assertEq(uint8(vault.kindOf(WETH)), uint8(BankrVault.Kind.None));
        assertEq(uint8(vault.kindOf(BNKR)), uint8(BankrVault.Kind.None));
        vm.prank(alice);
        vm.expectRevert(BankrVault.NotBankrCoin.selector);
        vault.lock(WETH, 1, alice, uint64(block.timestamp + 2 days), false);
    }

    // ------------------------------------------------------------------ Hook coins earn

    function test_forkBankr_hookLockEarnsAndClaimsEth() public {
        _requireStream(HOOK_A, 1800);
        uint256 amt = _grab(HOOK_A, alice, 0.01e27);
        uint256 id = _lock(alice, HOOK_A, amt, 30 days, false);
        (, address dist, address quote, bool native,) = vault.poolOf(HOOK_A);
        assertEq(quote, WETH);
        assertTrue(native);
        assertFalse(IHolderRewardsDistributor(dist).rewardExcluded(address(vault)));

        vm.warp(block.timestamp + 30 minutes);
        uint256 view_ = vault.claimable(id);
        console.log("claimable after 30 min (wei)", view_);
        assertGt(view_, 0, "locked supply earns");

        uint256 e0 = alice.balance;
        uint256 g = gasleft();
        vm.prank(alice);
        vault.claimAll(id, alice);
        console.log("claimAll gas (with distributor claim)", g - gasleft());
        uint256 got = alice.balance - e0;
        console.log("paid as ETH (wei)", got);
        assertApproxEqRel(got, view_, 0.001e18, "paid what the view showed");
        assertEq(IERC20(WETH).balanceOf(alice), 0, "WETH paid out as ETH");
        assertEq(vault.claimable(id), 0);
    }

    function test_forkBankr_lateLockerGetsNoBackpay() public {
        _requireStream(HOOK_A, 2400);
        uint256 amt = _grab(HOOK_A, alice, 0.01e27);
        _grab(HOOK_A, bob, amt);
        uint256 a = _lock(alice, HOOK_A, amt, 30 days, false);
        vm.warp(block.timestamp + 20 minutes);
        uint256 b = _lock(bob, HOOK_A, amt, 30 days, false);
        assertGt(vault.claimable(a), 0);
        assertEq(vault.claimable(b), 0, "late locker starts at zero");

        uint256 a0 = vault.claimable(a);
        vm.warp(block.timestamp + 15 minutes);
        uint256 da = vault.claimable(a) - a0;
        uint256 db = vault.claimable(b);
        assertGt(db, 0);
        assertApproxEqRel(da, db, 0.01e18, "equal locks earn equally from here");
    }

    function test_forkBankr_releaseKeepsRewards() public {
        _requireStream(HOOK_B, 1800);
        uint256 amt = _grab(HOOK_B, alice, 0.01e27);
        uint256 id = _lock(alice, HOOK_B, amt, 1 days, true); // vest over a day
        vm.warp(block.timestamp + 20 minutes);
        uint256 rel = vault.releasable(id);
        assertGt(rel, 0);
        vm.prank(alice);
        vault.release(id, alice);
        assertEq(IERC20(HOOK_B).balanceOf(alice), rel);
        uint256 kept = vault.claimable(id);
        assertGt(kept, 0, "rewards earned before the release stay claimable");
        vm.prank(alice);
        vault.claim(id, alice);
        assertEq(vault.claimable(id), 0);
    }

    // ------------------------------------------------------------------ Doppler coins lock, earn nothing

    function test_forkBankr_dopplerLockAndRelease() public {
        uint256 amt = _grab(DOPPLER, alice, 1e24);
        uint256 id = _lock(alice, DOPPLER, amt, 1 days, false);
        (BankrVault.Kind k,,,,) = vault.poolOf(DOPPLER);
        assertEq(uint8(k), uint8(BankrVault.Kind.Doppler));
        assertEq(vault.claimable(id), 0);
        vm.prank(alice);
        vm.expectRevert(BankrVault.NothingToClaim.selector);
        vault.claimAll(id, alice);
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        vault.release(id, alice);
        assertEq(IERC20(DOPPLER).balanceOf(alice), amt);
    }

    // ------------------------------------------------------------------ market and loans

    function test_forkBankr_saleWithRealRewards() public {
        _requireStream(HOOK_A, 1800);
        uint256 amt = _grab(HOOK_A, alice, 0.01e27);
        uint256 id = _lock(alice, HOOK_A, amt, 30 days, false);
        address box = market.boxOf(alice);
        vm.prank(alice);
        vault.transferLock(id, box);
        vm.prank(alice);
        uint256 lid = market.list(address(vault), id, 0.2 ether);
        vm.warp(block.timestamp + 20 minutes);
        uint256 pending = vault.claimable(id);
        assertGt(pending, 0, "earns while listed");

        uint256 a0 = alice.balance;
        uint256 g = gasleft();
        vm.prank(bob);
        market.buy{value: 0.2 ether}(lid);
        console.log("buy gas", g - gasleft());
        assertEq(vault.getLock(id).owner, bob);
        assertApproxEqRel(alice.balance - a0, 0.18 ether + pending, 0.001e18, "90% plus listing-period rewards");
        assertEq(treasury.balance, 0.02 ether);
        assertEq(vault.claimable(id), 0, "buyer starts clean");
    }

    function test_forkBankr_selfRepayingLoan() public {
        _requireStream(HOOK_A, 2400);
        uint256 amt = _grab(HOOK_A, alice, 0.05e27);
        uint256 id = _lock(alice, HOOK_A, amt, 60 days, false);
        address box = loans.boxOf(alice);
        vm.prank(alice);
        vault.transferLock(id, box);
        vm.prank(alice);
        uint256 loanId = loans.request(address(vault), id, 0.01 ether, 0.011 ether, 30 days);
        assertTrue(loans.selfRepaying(loanId));
        vm.prank(lender);
        loans.fund{value: 0.01 ether}(loanId);

        vm.warp(block.timestamp + 30 minutes);
        uint256 got = loans.collect(loanId);
        console.log("collected into the debt (wei)", got);
        assertGt(got, 0);
        assertEq(loans.getLoan(loanId).paid, got);
    }

    // ------------------------------------------------------------------ helpers

    function _lock(address who, address token, uint256 amt, uint64 dur, bool vesting) internal returns (uint256 id) {
        vm.startPrank(who);
        IERC20(token).approve(address(vault), amt);
        uint256 g = gasleft();
        id = vault.lock(token, amt, who, uint64(block.timestamp) + dur, vesting);
        console.log("lock gas", g - gasleft());
        vm.stopPrank();
    }

    /// @dev Real holders first (keeps the coin's own reward accounting exact); the pool manager as a fallback.
    function _grab(address token, address to, uint256 amt) internal returns (uint256) {
        address[7] memory holders = [
            0x052c8b073805E546b1fa425a21b98737ecf8E334,
            0x567ea6489650C6C76960bC1E4043C2119EE5c86D,
            0x4513527629C72E72f5E5D5a1BB8620cBfe5DF2e7,
            0x0df711Bc873b5ddE179f164C07A43b3d5dB8796a,
            0x87a9b466b59bD59D371e74AFF8E0b4333527904C,
            0xdE5eCb7690bae366054C745C814031820cb1b665,
            0xC5AA576AaEF1809BcebD0f795787e1aD8D3E1fF9
        ];
        for (uint256 i; i < holders.length; ++i) {
            if (IERC20(token).balanceOf(holders[i]) >= amt) {
                vm.prank(holders[i]);
                IERC20(token).transfer(to, amt);
                return amt;
            }
        }
        require(IERC20(token).balanceOf(POOL_MANAGER) >= amt, "no source for test tokens");
        vm.prank(POOL_MANAGER);
        IERC20(token).transfer(to, amt);
        return amt;
    }

    /// @dev Skips when the coin's WETH stream won't run for `secs` more (the test needs live rewards).
    function _requireStream(address token, uint256 secs) internal {
        IHolderRewardsDistributor d = IHolderRewardsDistributor(HOOK_REWARDS.distributorOfToken(token));
        (bool ok, bytes memory ret) = address(d).staticcall(abi.encodeWithSignature("streamOf(uint8)", uint8(1)));
        require(ok, "streamOf");
        (, uint256 periodFinish, uint256 rate,,,) = abi.decode(ret, (bool, uint256, uint256, uint256, uint256, uint256));
        if (periodFinish < block.timestamp + secs || rate == 0) {
            console.log("stream not open long enough; skipping");
            vm.skip(true);
        }
    }
}
