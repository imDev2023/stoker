// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @notice Test-only code that removes liquidity as v4 lets a position's owner remove it: etched at the
///         factory's address it tries the factory's own Seed Position, at the Tax Vault's a Support Liquidity
///         position, and deployed at an address of its own it is a stranger's attempt. Only the hook's refusal
///         can stop it.
/// @dev It takes what a removal returns. Until the review of PR #285 it did not: a removal the hook let
///      through then left the PoolManager owing this contract the liquidity's worth, the unlock ended in
///      `CurrencyNotSettled`, and every test read that revert as the hook's refusal. A hook that refused a
///      zero-liquidity poke and passed real removals would have been green everywhere.
contract SeedRemover is IUnlockCallback {
    IPoolManager internal immutable pm;
    /// Where whatever a removal returns is taken: an address of nobody's, with no code, that no asset blocks.
    address public constant TAKEN_TO = address(uint160(uint256(keccak256("stoker.test.SeedRemover.takenTo"))));

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function remove(PoolKey calldata key, int24 lower, int24 upper, int256 liquidity) external {
        pm.unlock(abi.encode(key, lower, upper, liquidity));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, int24 lower, int24 upper, int256 liquidity) =
            abi.decode(data, (PoolKey, int24, int24, int256));
        (BalanceDelta delta,) = pm.modifyLiquidity(key, ModifyLiquidityParams(lower, upper, -liquidity, 0), "");
        _take(key.currency0, delta.amount0());
        _take(key.currency1, delta.amount1());
        return "";
    }

    function _take(Currency currency, int128 amount) internal {
        if (amount > 0) pm.take(currency, TAKEN_TO, uint128(amount));
    }
}
