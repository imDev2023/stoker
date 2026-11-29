// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Position} from "@uniswap/v4-core/src/libraries/Position.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";

import {StokerFactory} from "../../src/StokerFactory.sol";
import {StokerHook} from "../../src/StokerHook.sol";
import {StokerCoin} from "../../src/StokerCoin.sol";
import {StokerKeys} from "../../src/StokerKeys.sol";
import {QuoteRegistry} from "../../src/QuoteRegistry.sol";
import {TaxVault} from "../../src/TaxVault.sol";
import {HoldersPartStandIn} from "./HoldersPartStandIn.sol";
import {IHoldersPart} from "../../src/interfaces/IHoldersPart.sol";

/// @notice What the local tests and the fork tests share: deploying our contracts against a PoolManager,
///         launching, swapping, and reading the books from outside.
abstract contract StokerTestBase is Test {
    using StateLibrary for IPoolManager;

    /// The coin opens with its whole supply worth about 24.8 units of the Quote Asset (the spike's figure;
    /// a Listing's real value is the registry's, ADR 0024). A tick of quote raw units per coin raw unit.
    int24 internal constant START_TICK = -244_200;
    int24 internal constant TICK_SPACING = 200;
    uint16 internal constant PLATFORM_FEE_BPS = 100; // 1.00% (ADR 0027)
    uint16 internal constant CREATOR_SHARE_BPS = 5_000; // the Creator Ladder's first tier (ADR 0020, ADR 0027)
    uint16 internal constant SECOND_TIER_SHARE_BPS = 6_000; // its second tier, after 15 Active Days (#248)
    uint16 internal constant TOP_TIER_SHARE_BPS = 7_000; // its top tier, after 30
    /// The Listing's Graduation multiple (ADR 0024: 20 at first) and its Referrer Fee cap (1.00%, as
    /// Solana's referral cap on SOL, #21; the owner sets each Listing's own, ADR 0027).
    uint16 internal constant GRADUATION_MULTIPLE = 20;
    uint16 internal constant REFERRER_FEE_CAP_BPS = 100;
    uint256 internal constant SUPPLY = 1e12 * 1e18;
    /// The Tax Vault's settings (#245): a piece is at most 0.5% of the pool's Quote Asset depth (ADR 0025),
    /// a pool takes one buy and one Support Liquidity piece a minute, and Support Liquidity reaches ten tick
    /// spacings below the price.
    uint16 internal constant PIECE_BPS = 50;
    uint32 internal constant PIECE_INTERVAL = 60;
    int24 internal constant SUPPORT_WIDTH_SPACINGS = 10;
    /// The Opening Fee's settings (#246, ADR 0026): a buy's fees take 99% together at the launch's own
    /// second, the Opening Fee falling to nothing over 20 seconds.
    uint16 internal constant OPENING_FEE_START_BPS = 9_900;
    uint32 internal constant OPENING_FEE_DURATION = 20;

    /// The launch helpers move the clock past the Opening Fee after launching, so a test about anything else
    /// trades as it did before #246; the Opening Fee's own tests set this to trade inside it.
    bool internal _tradeInOpening;
    /// The start figure the fixture deploys with; a test of a lower figure sets it before `setUp`.
    uint16 internal openingFeeStartBps = OPENING_FEE_START_BPS;
    /// The Reference Price's settings (#271): it follows a dearer coin by 2 ticks a minute (about 1.2% an
    /// hour), a cheaper one by 60,000 ticks a minute (any fall within seconds), and a buy goes through only
    /// while the coin's price stands at or below it (a band of 0), so the vault's own buys raise the price by
    /// one piece and then no faster than the reference follows.
    uint24 internal constant REFERENCE_RISE = 2;
    uint24 internal constant REFERENCE_FALL = 60_000;
    uint24 internal constant BUY_BAND = 0;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG
        | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_DONATE_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    IPoolManager internal pm;
    IERC20 internal quote;
    StokerFactory internal factory;
    StokerHook internal hook;
    StokerKeys internal keys;
    QuoteRegistry internal registry;
    PoolSwapTest internal swapRouter;
    TaxVault internal taxVault;
    /// Stands in for the Distributor (#247) behind `IHoldersPart`.
    HoldersPartStandIn internal holdersPart;

    /// The Admin (ADR 0030): it writes the Quote Registry, and the platform's share of every fee is
    /// booked to its address.
    address internal platform = makeAddr("platform");
    address internal creator;
    uint256 internal creatorKey;
    address internal trader = makeAddr("trader");
    address internal stranger = makeAddr("stranger");

    /// Deploys the keys with `platform` as the Admin, the Quote Registry, the factory and (from the
    /// factory's constructor) the hook, and lists `quote` at START_TICK.
    function _deployStoker() internal {
        (creator, creatorKey) = makeAddrAndKey("creator");
        keys = new StokerKeys(platform);
        registry = new QuoteRegistry(keys, TICK_SPACING);
        // What the Tax Vault hands the holders' part to, made for the vault's future address (the next
        // deployment after it): the stand-in here, the real Distributor in the Distributor's fixtures.
        IHoldersPart part = _deployHoldersPart(vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1));

        // The Tax Vault next, made for the factory's future address (the next deployment after it).
        address factoryAddr = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        taxVault = new TaxVault(
            pm,
            factoryAddr,
            part,
            PIECE_BPS,
            PIECE_INTERVAL,
            SUPPORT_WIDTH_SPACINGS,
            REFERENCE_RISE,
            REFERENCE_FALL,
            BUY_BAND
        );

        // Mine the hook's salt for the factory's future address with plain arithmetic: HookMiner also
        // reads each candidate's code, which on a fork is one RPC call per salt.
        bytes32 initHash =
            keccak256(abi.encodePacked(type(StokerHook).creationCode, abi.encode(pm, keys, address(taxVault))));
        bytes32 salt;
        for (uint256 i;; i++) {
            address a = vm.computeCreate2Address(bytes32(i), initHash, factoryAddr);
            if (uint160(a) & Hooks.ALL_HOOK_MASK == HOOK_FLAGS) {
                salt = bytes32(i);
                break;
            }
        }
        (uint16 first, uint16 second, uint16 top) = _ladder();
        factory = new StokerFactory(
            pm, registry, PLATFORM_FEE_BPS, first, second, top, salt, taxVault, openingFeeStartBps, OPENING_FEE_DURATION
        );
        assertEq(address(factory), factoryAddr, "factory address");
        hook = factory.hook();
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, HOOK_FLAGS, "hook permission bits");

        vm.prank(platform);
        registry.list(address(quote), START_TICK, GRADUATION_MULTIPLE, REFERRER_FEE_CAP_BPS);

        swapRouter = new PoolSwapTest(pm);
    }

    /// The Creator Ladder's three shares the factory is deployed with (#248); a test that proves the hook
    /// reads them from a Launch's terms deploys with others.
    function _ladder() internal view virtual returns (uint16 first, uint16 second, uint16 top) {
        return (CREATOR_SHARE_BPS, SECOND_TIER_SHARE_BPS, TOP_TIER_SHARE_BPS);
    }

    /// Deploys `initCode` from this contract through an external call, so `vm.expectRevert` sees the
    /// creation revert one call deep. A `new` in the test's own frame is a cheatcode deployment at the test's
    /// depth: an expected revert there ends the whole test as a pass, and every case after the first is never
    /// run (gotcha 31).
    function create(bytes memory initCode) external returns (address a) {
        assembly ("memory-safe") {
            a := create(0, add(initCode, 0x20), mload(initCode))
            if iszero(a) {
                returndatacopy(0, 0, returndatasize())
                revert(0, returndatasize())
            }
        }
    }

    /// Deploys what the Tax Vault hands the holders' part to, in exactly one deployment, for the vault at
    /// `taxVault_`, which is deployed next. The tax tests use the stand-in, which counts each deposit; the
    /// Distributor's fixtures override this with the real Distributor (#247).
    function _deployHoldersPart(address) internal virtual returns (IHoldersPart) {
        holdersPart = new HoldersPartStandIn();
        return holdersPart;
    }

    // ---------------------------------------------------------------- launching

    function _params(bool quoteIsCurrency0, uint256 firstBuy)
        internal
        view
        returns (StokerFactory.LaunchParams memory p)
    {
        p.name = "Test Coin";
        p.symbol = "TEST";
        p.quote = address(quote);
        p.salt = _saltFor(quoteIsCurrency0, creator, p.name, p.symbol);
        p.creatorDestination = address(0); // the Creator's own wallet
        p.firstBuy = firstBuy;
    }

    /// Finds a coin salt that sorts the coin on the chosen side of the Quote Asset in the pool's key.
    function _saltFor(bool quoteIsCurrency0, address who, string memory name, string memory symbol)
        internal
        view
        returns (bytes32 salt)
    {
        bytes32 initHash = keccak256(abi.encodePacked(type(StokerCoin).creationCode, abi.encode(name, symbol)));
        for (uint256 i;; i++) {
            address coin = vm.computeCreate2Address(keccak256(abi.encode(who, bytes32(i))), initHash, address(factory));
            if ((address(quote) < coin) == quoteIsCurrency0) return salt = bytes32(i);
        }
    }

    function _launch(bool quoteIsCurrency0, uint256 firstBuy) internal returns (address coin, PoolKey memory key) {
        StokerFactory.LaunchParams memory p = _params(quoteIsCurrency0, firstBuy);
        vm.startPrank(creator);
        quote.approve(address(factory), firstBuy);
        PoolId id;
        (coin, id) = factory.launch(p);
        vm.stopPrank();
        _pastOpening();
        key = _keyFor(coin);
        assertEq(PoolId.unwrap(key.toId()), PoolId.unwrap(id), "pool id");
        assertEq(address(quote) < coin, quoteIsCurrency0, "currency order");
    }

    /// Moves the clock to the end of the Opening Fee just launched, unless the test trades inside it.
    function _pastOpening() internal {
        if (!_tradeInOpening) vm.warp(vm.getBlockTimestamp() + OPENING_FEE_DURATION);
    }

    function _keyFor(address coin) internal view returns (PoolKey memory) {
        bool q0 = address(quote) < coin;
        return PoolKey({
            currency0: Currency.wrap(q0 ? address(quote) : coin),
            currency1: Currency.wrap(q0 ? coin : address(quote)),
            fee: 0,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(hook))
        });
    }

    /// An ERC-2612 permit for the factory signed by the Creator's key.
    function _permit(uint256 value, uint256 deadline) internal view returns (StokerFactory.PermitSignature memory s) {
        IERC20Permit token = IERC20Permit(address(quote));
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                creator,
                address(factory),
                value,
                token.nonces(creator),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (s.v, s.r, s.s) = vm.sign(creatorKey, digest);
        s.deadline = deadline;
    }

    // ---------------------------------------------------------------- reading from outside

    function _isQuote0(PoolKey memory key) internal view returns (bool) {
        return Currency.unwrap(key.currency0) == address(quote);
    }

    function _coin(PoolKey memory key) internal view returns (IERC20) {
        return IERC20(Currency.unwrap(_isQuote0(key) ? key.currency1 : key.currency0));
    }

    function _quoteCurrency() internal view returns (Currency) {
        return Currency.wrap(address(quote));
    }

    function _credit(address owner) internal view returns (uint256) {
        return hook.creditOf(owner, _quoteCurrency());
    }

    /// The hook's ERC-6909 claims on the Quote Asset in the PoolManager: what backs every Credit.
    function _hookClaims() internal view returns (uint256) {
        return pm.balanceOf(address(hook), _quoteCurrency().toId());
    }

    function _seedLiquidity(PoolKey memory key) internal view returns (uint128) {
        (int24 lower, int24 upper) = factory.seedRange(key.toId());
        return pm.getPositionLiquidity(key.toId(), Position.calculatePositionKey(address(factory), lower, upper, 0));
    }

    function _poolLiquidity(PoolKey memory key) internal view returns (uint128) {
        return pm.getLiquidity(key.toId());
    }

    // ---------------------------------------------------------------- trading through the test router

    /// `buy` spends the Quote Asset for the coin; `exactIn` pins the amount paid, otherwise the amount received.
    function _swap(PoolKey memory key, address who, bool buy, bool exactIn, uint256 amount)
        internal
        returns (BalanceDelta d)
    {
        _approveRouter(key, who);
        d = _swapApproved(key, who, buy, exactIn, amount);
    }

    function _approveRouter(PoolKey memory key, address who) internal {
        vm.startPrank(who);
        _coin(key).approve(address(swapRouter), type(uint256).max);
        quote.approve(address(swapRouter), type(uint256).max);
        vm.stopPrank();
    }

    /// The swap alone, one external call, for a test that expects it to revert.
    function _swapApproved(PoolKey memory key, address who, bool buy, bool exactIn, uint256 amount)
        internal
        returns (BalanceDelta d)
    {
        bool zeroForOne = buy == _isQuote0(key);
        d = _swapWithData(
            key, who, buy, exactIn, amount, zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1, ""
        );
    }

    /// The swap alone with a price limit and the `hookData` a front-end puts in it (#243), approved first.
    function _swapWithData(
        PoolKey memory key,
        address who,
        bool buy,
        bool exactIn,
        uint256 amount,
        uint160 limit,
        bytes memory hookData
    ) internal returns (BalanceDelta d) {
        vm.prank(who);
        d = swapRouter.swap(
            key,
            SwapParams({
                zeroForOne: buy == _isQuote0(key),
                amountSpecified: exactIn ? -int256(amount) : int256(amount),
                sqrtPriceLimitX96: limit
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            hookData
        );
    }

    /// The error a hook's refusal arrives as, wrapped by the PoolManager.
    function _hookError(bytes4 callback, bytes memory reason) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            callback,
            reason,
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );
    }

    /// The hook's refusal of a removal, by name: what a test of the lock expects, never any revert at all.
    function _removalRefused() internal view returns (bytes memory) {
        return _hookError(
            IHooks.beforeRemoveLiquidity.selector, abi.encodeWithSelector(StokerHook.SeedPositionLocked.selector)
        );
    }

    // ---------------------------------------------------------------- the Referrer Fee (#243)

    /// The `hookData` naming a referrer and a Referrer Fee: two words, the referrer's address and the fee
    /// in basis points of the Quote Asset's side.
    function _referral(address referrer, uint256 feeBps) internal pure returns (bytes memory) {
        return abi.encode(referrer, feeBps);
    }

    /// A fee on a known net amount when the Platform Fee and a Referrer Fee together are `totalBps`, so each
    /// is its rate of net plus both fees, rounded up.
    function _feeOnNetWith(uint256 net, uint256 feeBps, uint256 totalBps) internal pure returns (uint256) {
        return (net * feeBps + (10_000 - totalBps) - 1) / (10_000 - totalBps);
    }

    /// A fee of a known gross amount at `feeBps`, rounded up.
    function _feeOnGrossAt(uint256 gross, uint256 feeBps) internal pure returns (uint256) {
        return (gross * feeBps + 9_999) / 10_000;
    }

    // ---------------------------------------------------------------- the native asset (#242)

    /// The native asset in a v4 pool key: the zero address, always currency0 (never WETH, #249).
    Currency internal constant NATIVE = Currency.wrap(address(0));

    /// The coin opens with its whole supply worth about 1.6 of the native asset (about $5,000 of ETH, the
    /// Opening Value of ADR 0024; a Listing's real value is the registry's). Wei per coin raw unit.
    int24 internal constant NATIVE_START_TICK = -271_200;

    uint256 internal _nativeLaunches;

    function _listNative() internal {
        vm.prank(platform);
        registry.list(address(0), NATIVE_START_TICK, GRADUATION_MULTIPLE, REFERRER_FEE_CAP_BPS);
    }

    function _nativeParams(uint256 firstBuy, address destination)
        internal
        returns (StokerFactory.LaunchParams memory p)
    {
        p.name = "Native Coin";
        p.symbol = "NATV";
        p.quote = address(0);
        // The native asset sorts first whatever the coin's address, so any fresh salt will do.
        p.salt = bytes32(++_nativeLaunches);
        p.creatorDestination = destination;
        p.firstBuy = firstBuy;
    }

    /// One call with value: the Creator launches a coin paired with the native asset, the First Buy paid
    /// with the value sent. No approval and no permit.
    function _launchNative(uint256 firstBuy, address destination) internal returns (address coin, PoolKey memory key) {
        StokerFactory.LaunchParams memory p = _nativeParams(firstBuy, destination);
        PoolId id;
        vm.prank(creator);
        (coin, id) = factory.launch{value: firstBuy}(p);
        _pastOpening();
        key = _nativeKey(coin);
        assertEq(PoolId.unwrap(key.toId()), PoolId.unwrap(id), "pool id");
    }

    function _nativeKey(address coin) internal view returns (PoolKey memory) {
        return PoolKey({
            currency0: NATIVE,
            currency1: Currency.wrap(coin),
            fee: 0,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(hook))
        });
    }

    function _nativeCredit(address owner) internal view returns (uint256) {
        return hook.creditOf(owner, NATIVE);
    }

    /// The hook's ERC-6909 claims on the native asset in the PoolManager: what backs every native Credit.
    function _nativeClaims() internal view returns (uint256) {
        return pm.balanceOf(address(hook), NATIVE.toId());
    }

    /// A swap in a pool paired with the native asset through the test router. A buy sends its native side
    /// as value: `amount` on exact in, `maxIn` on exact out, the rest refunded by the router.
    function _swapNative(PoolKey memory key, address who, bool buy, bool exactIn, uint256 amount, uint256 maxIn)
        internal
        returns (BalanceDelta d)
    {
        vm.prank(who);
        IERC20(Currency.unwrap(key.currency1)).approve(address(swapRouter), type(uint256).max);
        d = _swapNativeApproved(
            key, who, buy, exactIn, amount, maxIn, buy ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        );
    }

    /// The swap alone, one external call, with a price limit of the caller's choosing.
    function _swapNativeApproved(
        PoolKey memory key,
        address who,
        bool buy,
        bool exactIn,
        uint256 amount,
        uint256 maxIn,
        uint160 limit
    ) internal returns (BalanceDelta d) {
        d = _swapNativeWithData(key, who, buy, exactIn, amount, maxIn, limit, "");
    }

    /// The same, carrying the `hookData` a front-end puts in it (#243).
    function _swapNativeWithData(
        PoolKey memory key,
        address who,
        bool buy,
        bool exactIn,
        uint256 amount,
        uint256 maxIn,
        uint160 limit,
        bytes memory hookData
    ) internal returns (BalanceDelta d) {
        uint256 value = buy ? (exactIn ? amount : maxIn) : 0;
        vm.prank(who);
        d = swapRouter.swap{value: value}(
            key,
            SwapParams({
                zeroForOne: buy, // the native asset is currency0, so a buy is zero for one
                amountSpecified: exactIn ? -int256(amount) : int256(amount),
                sqrtPriceLimitX96: limit
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            hookData
        );
    }

    /// The Platform Fee on a swap whose gross Quote Asset side is known (a buy's input, a sell's output
    /// before the fee), rounded up in the platform's favour.
    function _feeOnGross(uint256 gross) internal pure returns (uint256) {
        return (gross * PLATFORM_FEE_BPS + 9_999) / 10_000;
    }

    /// The Platform Fee on a swap whose net Quote Asset side is known (what reaches the pool on a buy,
    /// what reaches the trader on a sell), so that the fee is 1.00% of net plus fee, rounded up.
    function _feeOnNet(uint256 net) internal pure returns (uint256) {
        return (net * PLATFORM_FEE_BPS + (10_000 - PLATFORM_FEE_BPS) - 1) / (10_000 - PLATFORM_FEE_BPS);
    }
}
