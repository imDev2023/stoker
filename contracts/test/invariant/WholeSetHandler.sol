// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {StokerHook} from "../../src/StokerHook.sol";
import {StokerKeys} from "../../src/StokerKeys.sol";
import {StokerCreatorLock} from "../../src/StokerCreatorLock.sol";
import {QuoteRegistry} from "../../src/QuoteRegistry.sol";
import {TaxVault} from "../../src/TaxVault.sol";
import {Distributor} from "../../src/Distributor.sol";
import {EarningsDestination} from "../../src/destinations/EarningsDestination.sol";
import {Merkle} from "../utils/Merkle.sol";
import {WholeSetFixture} from "./WholeSetFixture.sol";

/// Drives the whole deployed set (#251). Traders trade in every pool, in all four kinds of swap, some naming
/// a referrer, some inside a Launch's opening seconds; coins of all three types are launched mid-campaign;
/// prices are lifted across Graduation Targets and dropped back, an hour is waited and Graduation recorded;
/// the ladder key raises, and everyone else tries to; a Keeper pays Credits, makes the Tax Vault's calls and
/// the Destinations' work; strangers fund coins; the round key posts rounds from either pot, in the Quote Asset
/// or the coin, for one, two or three holders, some of them false roots whose trees owe more than their
/// totals; the Guard cancels some, one at a time and by range; claims are pushed one and several to a call, on
/// rounds that may pay and on rounds that must not (inside their delay, cancelled, paid already, past their
/// total); Creators claim their locks, and others try to; the Admin writes the registry, lists and delists,
/// rotates the server keys, revokes one and leaves its role vacant, and hands itself over; the issuer blocks
/// and unblocks addresses; code at the factory's and the vault's own addresses, and a stranger's, tries to
/// remove liquidity; and time passes, by seconds, by the Graduation Hold's hour, by the Round Delay and by a
/// lock's week.
///
/// What it sees it measures from outside: around every trade, what each owner's Credit, the Tax Vault's claims
/// and the trader's balance moved by, against the fees worked out a second time from the trade's amount; what
/// each holder was paid and what each pot fell by, against the tree it built; where every price was left, so
/// Graduation is judged against a model kept here; around every call a key of ours makes, a hash of
/// everything no key may move; and after every call, what only ever grows, against its last reading.
contract WholeSetHandler is Test {
    WholeSetFixture internal immutable t;
    StokerHook internal immutable hook;
    TaxVault internal immutable vault;
    Distributor internal immutable distributor;
    StokerKeys internal immutable keys;
    QuoteRegistry internal immutable registry;
    address internal immutable factory;
    Currency internal constant NATIVE = Currency.wrap(address(0));

    address[4] internal actors;
    address[3] internal holders;
    /// The addresses a server key is rotated among.
    address[4] internal spares;
    /// Who last held a role nobody holds now: the key the Admin revoked, which goes on trying.
    mapping(StokerKeys.Role role => address) internal _former;

    /// A round as the campaign posted it. A tree names one, two or three of the holders; an honest tree owes
    /// its total, and a false one owes its total to each holder it names.
    struct Round {
        uint256 pool;
        bool earnings;
        Currency asset;
        uint256 total;
        uint256 postedAt;
        uint256[3] leaf;
        bool[3] paidTo;
        uint256 paidSum;
        bool cancelled;
    }

    struct Spot {
        uint256 pool;
        int24 lower;
        int24 upper;
    }

    Round[] internal _rounds;
    Spot[] internal _spots;
    uint256[] internal _graduated;
    mapping(bytes32 spot => uint128) public supportExpected;
    mapping(bytes32 spot => bool) internal _spotKnown;

    // What the campaign did, so a green run can be read.
    uint256 public swaps;
    uint256 public referredSwaps;
    uint256 public feeChecks; // trades whose Credits were read per owner against the rule
    uint256[3] public launchesOfType;
    uint256 public lifts;
    uint256 public graduations;
    uint256 public raises;
    uint256[3] public appliesOfKind;
    uint256 public burnPieces;
    uint256 public supportPieces;
    uint256 public holdersBuys;
    uint256 public partsPassed;
    uint256 public fundings;
    uint256 public payouts;
    uint256 public roundsPosted;
    uint256 public falseRootsPosted;
    uint256 public roundsCancelled;
    uint256 public rangeCancels;
    uint256 public roundsPaid; // rounds that paid a claim
    uint256 public earningsRoundsPaid;
    uint256 public coinRoundsPaid;
    uint256 public claimsPaid;
    uint256 public batchesOfSeveral; // calls that carried more than one claim and went through
    uint256 public claimsPassedOver; // a claim paid already, sent again: the call goes through and pays nothing
    uint256 public claimsRefusedInDelay; // each refused by its name
    uint256 public claimsRefusedCancelled;
    uint256 public claimsStoppedAtTotal;
    uint256 public lockClaims;
    uint256 public adminWrites;
    uint256 public listings;
    uint256 public pairedDelists; // delistings of an asset coins are paired with
    uint256 public keyRotations;
    uint256 public revokes; // a key revoked and its role left vacant
    uint256 public callsWhileVacant; // calls of a key of ours made while a role was vacant
    uint256 public adminHandovers;
    uint256 public removalsTried; // by code at the position's own owner
    uint256 public strangersRemovals; // by a stranger's code
    uint256 public watches; // how often what only grows was read

    // What must never happen: each is asserted zero by an invariant.
    uint256 public feeSplitBroken; // a fee that was not the rule's, or whose Credits went to the wrong owners
    uint256 public tierLowered; // a raise that did not raise
    uint256 public tierMovedWithoutARaise; // a tier that is not the one the last raise here left
    uint256 public wrongRaiser; // a raise by anyone but the ladder key of the moment, or of an ungraduated coin
    uint256 public graduatedWrongly; // Graduation recorded off the hour of a price that stood
    uint256 public graduationMoved; // a recorded Graduation that changed
    uint256 public keyMovedSomething; // a key's call after which something no key may move had moved
    uint256 public payoutMisdirected; // a Payout Call that paid anyone but a Credit's owner, or another sum
    uint256 public lockBreached; // a Creator Lock claimed by anyone but its Creator
    uint256 public liquidityRemoved; // a removal that went through
    uint256 public removalsNotRefusedByName; // a removal stopped by anything but the hook's refusal
    uint256 public wrongCoinApplied; // a Destination's work for a coin that names another
    uint256 public misapplied; // work that applied other than what the coin had earned and not applied
    uint256 public potMixups; // a root that reached past its own pot, or a claim that moved another pot
    uint256 public wrongPoster; // a root posted by anyone but the round key of the moment
    uint256 public roundMisbehaved; // a claim or a cancel that did other than the round's own book says
    uint256 public seriesShrank; // something that only grows read lower than before
    uint256 public seriesShrankAt; // which, by its place in the fixture's series

    // Models kept from outside.
    mapping(uint256 pool => uint256) public aboveSince; // when a call first left the price at or above the target
    mapping(uint256 pool => uint256) public seenGraduatedAt;
    mapping(uint256 pool => uint8) public seenTier;
    /// A coin's Creator Tier as this campaign's own calls made it: the first at launch, and whatever a raise
    /// that went through named. The share of every fee is worked out from it, never from the hook's word.
    mapping(uint256 pool => uint8) public ownTier;
    mapping(uint256 pool => mapping(bool earnings => mapping(Currency asset => uint256))) public deposited;
    mapping(uint256 pool => mapping(bool earnings => mapping(Currency asset => uint256))) public paid;
    mapping(Currency asset => uint256) public credited; // every fee and Referrer Fee an event reported
    mapping(Currency asset => uint256) public paidOut; // every Credit an event reported paid
    mapping(uint256 pool => uint256) public lockClaimed;
    mapping(uint256 pool => uint256) public applied;
    mapping(uint256 pool => uint256) public strangersBurn;
    mapping(uint256 pool => uint256) public strangersSupport;
    /// What only ever grows, as the last call left it (`WholeSetFixture.seriesNow`).
    uint256[] public seriesSeen;

    constructor(WholeSetFixture t_) {
        t = t_;
        (address hook_, address vault_, address distributor_, address keys_, address registry_, address factory_) =
            t_.contracts();
        hook = StokerHook(payable(hook_));
        vault = TaxVault(payable(vault_));
        distributor = Distributor(distributor_);
        keys = StokerKeys(keys_);
        registry = QuoteRegistry(registry_);
        factory = factory_;
        actors = [makeAddr("w0"), makeAddr("w1"), makeAddr("w2"), makeAddr("w3")];
        holders = [makeAddr("wh0"), makeAddr("wh1"), makeAddr("wh2")];
        spares = [makeAddr("spare0"), makeAddr("spare1"), makeAddr("spare2"), makeAddr("spare3")];
        for (uint256 k; k < t_.poolCount(); k++) {
            seenTier[k] = 1;
            ownTier[k] = 1;
        }
        seriesSeen = t_.seriesNow();
    }

    function actorList() external view returns (address[4] memory) {
        return actors;
    }

    function roundCount() external view returns (uint256) {
        return _rounds.length;
    }

    /// A round's own book, as the campaign keeps it: what it was posted with, what it has paid, whether the
    /// Guard cancelled it, and whom of the three holders it has paid.
    function roundBook(uint256 i)
        external
        view
        returns (uint256 total, uint256 paidSum, bool cancelled, bool[3] memory paidTo)
    {
        Round storage r = _rounds[i];
        return (r.total, r.paidSum, r.cancelled, r.paidTo);
    }

    function spotCount() external view returns (uint256) {
        return _spots.length;
    }

    function spotAt(uint256 i) external view returns (uint256 pool, int24 lower, int24 upper, uint128 expected) {
        Spot memory s = _spots[i];
        return (s.pool, s.lower, s.upper, supportExpected[_spotId(s.pool, s.lower, s.upper)]);
    }

    function graduatedCount() external view returns (uint256) {
        return _graduated.length;
    }

    function graduatedPool(uint256 i) external view returns (uint256) {
        return _graduated[i];
    }

    function holderList() external view returns (address[3] memory) {
        return holders;
    }

    /// What `holder` could still be paid in `asset` by the rounds posted and not cancelled. A false root owes
    /// each holder it names its whole total, and can pay that total once: its holders are counted in turn up to
    /// what it has left.
    function owedInRounds(address holder, Currency asset) external view returns (uint256 owed) {
        for (uint256 i; i < _rounds.length; i++) {
            Round storage r = _rounds[i];
            if (r.cancelled || Currency.unwrap(r.asset) != Currency.unwrap(asset)) continue;
            uint256 left = r.total - r.paidSum;
            for (uint256 h; h < 3; h++) {
                if (r.paidTo[h] || r.leaf[h] == 0) continue;
                uint256 share = r.leaf[h] < left ? r.leaf[h] : left;
                left -= share;
                if (holders[h] == holder) owed += share;
            }
        }
    }

    /// What the rounds posted from one of a coin's pots still hold of it: the unpaid part of every round the
    /// Guard has not cancelled. A new root may owe the pot less exactly this, so a cancel must free what its
    /// round reserved and neither a payment nor anything else may move what a pot has free.
    function reservedByRounds(uint256 pool, bool earnings, Currency asset) external view returns (uint256 reserved) {
        for (uint256 i; i < _rounds.length; i++) {
            Round storage r = _rounds[i];
            if (
                r.cancelled || r.pool != pool || r.earnings != earnings
                    || Currency.unwrap(r.asset) != Currency.unwrap(asset)
            ) continue;
            reserved += r.total - r.paidSum;
        }
    }

    /// Who holds a role, or, while nobody does, the key the Admin revoked: a revoked key goes on trying, and
    /// the zero address is nobody a call could come from.
    function holderOrFormer(StokerKeys.Role role) public view returns (address who) {
        who = keys.holderOf(role);
        if (who == address(0)) who = _former[role];
        if (who == address(0)) who = t.strangerAddr();
    }

    function _pool(uint256 seed) internal view returns (uint256) {
        return seed % t.poolCount();
    }

    /// A seed of a billion or more, which is what the fuzzer mostly gives, prefers a pool the call can do
    /// something with; a smaller one names its pool exactly, as a test driving the handler by hand does.
    function _prefers(uint256 seed) internal pure returns (bool) {
        return seed >= 1e9;
    }

    /// The first pool from the seed's on that stands as asked against its Graduation Target and has not
    /// graduated; the seed's own when none does.
    function _poolStanding(uint256 seed, bool above) internal view returns (uint256) {
        uint256 n = t.poolCount();
        if (!_prefers(seed)) return seed % n;
        for (uint256 i; i < n; i++) {
            uint256 k = (seed % n + i) % n;
            if (seenGraduatedAt[k] == 0 && (aboveSince[k] != 0) == above) return k;
        }
        return seed % n;
    }

    /// The first pool from the seed's on that is a Reward Launch's (paid in the coin, when asked).
    function _rewardPool(uint256 seed, bool mustPayInTheCoin) internal view returns (uint256) {
        uint256 n = t.poolCount();
        if (!_prefers(seed)) return seed % n;
        for (uint256 i; i < n; i++) {
            uint256 k = (seed % n + i) % n;
            (bool reward, bool inTheCoin) = t.rewardOf(k);
            if (reward && (inTheCoin || !mustPayInTheCoin)) return k;
        }
        return seed % n;
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _spotId(uint256 pool, int24 lower, int24 upper) internal pure returns (bytes32) {
        return keccak256(abi.encode(pool, lower, upper));
    }

    /// A hash of every Support Liquidity position the campaign has seen added, for the fingerprint.
    function _supportDigest() internal view returns (bytes32 h) {
        for (uint256 i; i < _spots.length; i++) {
            Spot memory s = _spots[i];
            h = keccak256(abi.encode(h, t.supportNow(s.pool, s.lower, s.upper)));
        }
    }

    function _fingerprint() internal view returns (bytes32) {
        return t.fingerprint(_supportDigest());
    }

    /// The end of the window around a key's call: whatever the call did or was refused, nothing no key may
    /// move has moved. The call is counted apart when it was made while a role was vacant.
    function _closeWindow(bytes32 before) internal {
        if (_fingerprint() != before) keyMovedSomething++;
        for (uint256 r; r < 3; r++) {
            if (keys.holderOf(StokerKeys.Role(r)) == address(0)) {
                callsWhileVacant++;
                return;
            }
        }
    }

    // ------------------------------------------------ what only grows

    /// Every call of the handler ends here, whatever it did: what only ever grows is read and held against its
    /// last reading. The reading is kept in this contract, whose state a campaign keeps from call to call; the
    /// security standards' own mixin kept it in the test contract, written inside the invariant function, and
    /// Foundry discards what an invariant function writes, so it compared nothing (the review of PR #285).
    modifier watched() {
        _;
        _watch();
    }

    function _watch() internal {
        uint256[] memory nowIs = t.seriesNow();
        for (uint256 i; i < nowIs.length; i++) {
            if (nowIs[i] < seriesSeen[i]) {
                seriesShrank++;
                seriesShrankAt = i;
            }
            seriesSeen[i] = nowIs[i];
        }
        watches++;
    }

    // ------------------------------------------------ reading what happened from its events

    function _begin() internal {
        vm.recordLogs();
    }

    /// Discards what a call that reverted logged: its events are recorded all the same (gotcha 17).
    function _discard() internal {
        vm.getRecordedLogs();
    }

    /// Reads every event of the call that just went through, then looks at where it left every pool.
    function _end() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            bytes32 sig = l.topics.length == 0 ? bytes32(0) : l.topics[0];
            if (l.emitter == address(hook)) _readHook(l, sig);
            else if (l.emitter == address(vault)) _readVault(l, sig);
            else if (l.emitter == address(distributor)) _readDistributor(l, sig);
        }
        _observe();
    }

    /// The hook's own events, for every fee whoever's swap paid it, the Tax Vault's buys among them: the two
    /// Credits it reports sum to the fee, the Creator's being the share of the tier this campaign's own raises
    /// made. A trader's swap is held to more than the hook's word, in `_checkFees`.
    function _readHook(Vm.Log memory l, bytes32 sig) internal {
        if (sig == StokerHook.FeeCredited.selector) {
            (uint256 fee, uint256 creatorCredit, uint256 platformCredit) =
                abi.decode(l.data, (uint256, uint256, uint256));
            if (creatorCredit + platformCredit != fee) feeSplitBroken++;
            uint256 share = t.shareOfTier(ownTier[t.indexOf(PoolId.wrap(l.topics[1]))]);
            if (creatorCredit != fee * share / 10_000) feeSplitBroken++;
            credited[_currency(l.topics[2])] += fee;
        } else if (sig == StokerHook.ReferrerFeeCredited.selector) {
            credited[_currency(l.topics[2])] += abi.decode(l.data, (uint256));
        } else if (sig == StokerHook.CreditPaid.selector) {
            paidOut[_currency(l.topics[2])] += abi.decode(l.data, (uint256));
        }
    }

    function _readVault(Vm.Log memory l, bytes32 sig) internal {
        if (sig == TaxVault.SupportAdded.selector) {
            uint256 k = t.indexOf(PoolId.wrap(l.topics[1]));
            (int24 lower, int24 upper, uint128 liquidity,) = abi.decode(l.data, (int24, int24, uint128, uint256));
            bytes32 id = _spotId(k, lower, upper);
            if (!_spotKnown[id]) {
                _spotKnown[id] = true;
                _spots.push(Spot(k, lower, upper));
            }
            supportExpected[id] += liquidity;
        } else if (sig == TaxVault.HoldersPartPassed.selector) {
            uint256 k = t.indexOf(PoolId.wrap(l.topics[1]));
            (Currency asset, uint256 amount) = abi.decode(l.data, (Currency, uint256));
            deposited[k][false][asset] += amount;
        }
    }

    function _readDistributor(Vm.Log memory l, bytes32 sig) internal {
        if (sig == Distributor.EarningsDeposited.selector) {
            uint256 k = t.indexOfCoin(address(uint160(uint256(l.topics[1]))));
            deposited[k][true][_currency(l.topics[2])] += abi.decode(l.data, (uint256));
        }
    }

    function _currency(bytes32 topic) internal pure returns (Currency) {
        return Currency.wrap(address(uint160(uint256(topic))));
    }

    /// Where the call left every pool's price, against its Graduation Target: the model of the Graduation Hold
    /// kept from outside. A coin may be recorded graduated only an hour after a call first left its price at
    /// or above the target with no call leaving it under since, and what was recorded never changes. The
    /// record is judged before the price this call left is noted: a hold that ran its hour graduates the coin
    /// whatever the recording call then did to the price. A coin's Creator Tier, read here after every call,
    /// never falls.
    function _observe() internal {
        uint256 n = t.poolCount();
        uint256 nowIs = vm.getBlockTimestamp();
        for (uint256 k; k < n; k++) {
            (bool above, uint256 at, uint8 tier) = t.observe(k);
            if (seenGraduatedAt[k] != 0) {
                if (at != seenGraduatedAt[k]) graduationMoved++;
            } else if (at != 0) {
                seenGraduatedAt[k] = at;
                _graduated.push(k);
                if (aboveSince[k] == 0 || at != aboveSince[k] + 1 hours || nowIs < at) graduatedWrongly++;
            }
            if (!above) aboveSince[k] = 0;
            else if (aboveSince[k] == 0) aboveSince[k] = nowIs;

            if (tier < seenTier[k]) tierLowered++;
            if (tier != ownTier[k]) tierMovedWithoutARaise++;
            seenTier[k] = tier;
        }
    }

    // ------------------------------------------------ trading

    /// A trade of any of the four kinds, one time in four naming a referrer at up to the Listing's cap.
    function trade(uint256 poolSeed, uint256 actorSeed, bool buy, bool exactIn, uint256 amount, uint256 referrerSeed)
        public
        watched
    {
        uint256 k = _pool(poolSeed);
        address who = _actor(actorSeed);
        uint256 coins = IERC20(t.coinOf(k)).balanceOf(who);
        if (!buy && coins < 1e18) buy = true;
        uint256 unit = t.unitOf(k);
        if (buy) amount = exactIn ? bound(amount, unit / 100, 20 * unit) : bound(amount, 1e18, 1e28);
        else amount = exactIn ? bound(amount, 1e18, coins) : bound(amount, unit / 1_000, unit);
        address referrer;
        uint256 referrerBps;
        if (referrerSeed % 4 == 0) {
            referrer = _actor(referrerSeed / 4);
            referrerBps = bound(referrerSeed / 16, 1, 100);
        }
        if (_trade(k, who, buy, exactIn, amount, referrer, referrerBps) && referrer != address(0)) referredSwaps++;
    }

    /// More ways into a trade, so a run of the campaign always trades: every function here dilutes the trades
    /// of a run (gotcha 12).
    function buyOnly(uint256 poolSeed, uint256 actorSeed, uint256 amount, uint256 referrerSeed) external {
        trade(poolSeed, actorSeed, true, true, amount, referrerSeed);
    }

    function sellOnly(uint256 poolSeed, uint256 actorSeed, uint256 amount) external {
        trade(poolSeed, actorSeed, false, true, amount, 1);
    }

    function buyThenSell(uint256 poolSeed, uint256 actorSeed, uint256 amount) external {
        trade(poolSeed, actorSeed, true, true, amount, 1);
        trade(poolSeed, actorSeed, false, true, type(uint256).max, 1);
    }

    function buyExactOut(uint256 poolSeed, uint256 actorSeed, uint256 amount, uint256 referrerSeed) external {
        trade(poolSeed, actorSeed, true, false, amount, referrerSeed);
    }

    /// What one trade can move, read from outside before it and after: the Credit of the address the coin's
    /// Creator Credits are booked to, of the Admin of the moment and of the referrer named; every claim the
    /// PoolManager holds for the hook and for the Tax Vault in the asset; and what the trader holds of it.
    struct Books {
        uint256 creator;
        uint256 platform;
        uint256 referrer;
        uint256 hookClaims;
        uint256 vaultClaims;
        uint256 held;
    }

    function _books(Currency asset, address owner, address adminNow, address referrer, address who)
        internal
        view
        returns (Books memory b)
    {
        b.creator = hook.creditOf(owner, asset);
        b.platform = hook.creditOf(adminNow, asset);
        if (referrer != address(0)) b.referrer = hook.creditOf(referrer, asset);
        b.hookClaims = t.hookClaims(asset);
        b.vaultClaims = t.vaultClaims(asset);
        b.held = t.balanceIn(asset, who);
    }

    /// One trade through the test router, with each owner's Credit read around it.
    function _trade(
        uint256 k,
        address who,
        bool buy,
        bool exactIn,
        uint256 amount,
        address referrer,
        uint256 referrerBps
    ) internal returns (bool went) {
        t.topUp(who);
        Currency asset = t.quoteOf(k);
        address owner = t.creditOwnerOf(k);
        address adminNow = keys.admin();
        bytes memory hookData = referrer == address(0) ? bytes("") : abi.encode(referrer, referrerBps);
        Books memory before = _books(asset, owner, adminNow, referrer, who);
        _begin();
        try t.tradeAs(k, who, buy, exactIn, amount, hookData) {
            went = true;
            swaps++;
            _checkFees(k, buy, exactIn, amount, referrerBps, before, _books(asset, owner, adminNow, referrer, who));
            _end();
        } catch {
            _discard();
        }
    }

    /// The Credits of a fee, per owner, against the fee worked out from the trade's own amount (the review of
    /// PR #285: the hook's event was once the only witness, and its two numbers were compared with each
    /// other). The Quote Asset's side of the trade is what the trader paid or received, with what was taken
    /// from it; the four fees follow from it by the rule, kept in the fixture as a second copy; the Creator's
    /// Credit is the fee times the share of the tier this campaign last saw, booked to the address this
    /// campaign launched the coin with; the platform's is the rest, booked to the Admin of the moment; the
    /// referrer's is the Referrer Fee; nobody else's Credit moved; and the Tax Vault received the tax and the
    /// Opening Fee and nothing more. The tier is the one this campaign's own raises made (`ownTier`), which
    /// `_observe` holds the hook's to after every call. A hook that booked the Creator's share to the Admin, or
    /// a Referrer Fee to either, keeps every sum and fails here.
    function _checkFees(
        uint256 k,
        bool buy,
        bool exactIn,
        uint256 amount,
        uint256 referrerBps,
        Books memory b,
        Books memory a
    ) internal {
        feeChecks++;
        // A trade only ever adds to a Credit and to the claims, and moves the trader's balance one way. A
        // book that went the other way is counted here, never left to an underflow that would undo this call
        // and hide it.
        if (
            a.creator < b.creator || a.platform < b.platform || a.referrer < b.referrer || a.hookClaims < b.hookClaims
                || a.vaultClaims < b.vaultClaims || (buy ? a.held > b.held : a.held < b.held)
        ) {
            feeSplitBroken++;
            return;
        }
        uint256 creatorCredit = a.creator - b.creator;
        uint256 platformCredit = a.platform - b.platform;
        uint256 credits = a.hookClaims - b.hookClaims;
        uint256 toVault = a.vaultClaims - b.vaultClaims;
        // An exact-in trade's fees are rates of a known gross, an exact-out trade's of a known net.
        uint256 base;
        bool amountKept = true;
        if (buy) {
            uint256 paidIn = b.held - a.held;
            if (exactIn) {
                (base, amountKept) = (amount, paidIn == amount);
            } else if (paidIn < credits + toVault) {
                feeSplitBroken++;
                return;
            } else {
                base = paidIn - credits - toVault; // what reached the pool
            }
        } else {
            uint256 received = a.held - b.held;
            if (exactIn) base = received + credits + toVault; // what the pool paid out
            else (base, amountKept) = (amount, received == amount);
        }
        (uint256 fee, uint256 referrerFee, uint256 tax, uint256 opening) =
            t.feesByTheRule(k, buy, exactIn, base, referrerBps);
        if (
            !amountKept || creatorCredit + platformCredit != fee
                || creatorCredit != fee * t.shareOfTier(ownTier[k]) / 10_000 || a.referrer - b.referrer != referrerFee
                || credits != fee + referrerFee || toVault != tax + opening
        ) feeSplitBroken++;
    }

    // ------------------------------------------------ launching

    function launch(uint256 typeSeed, uint256 kindSeed, uint256 destinationSeed, bool withLock, uint256 firstBuySeed)
        external
        watched
    {
        if (t.poolCount() >= t.maxPools()) return;
        _begin();
        try t.launchNew(typeSeed, kindSeed, destinationSeed, withLock, firstBuySeed) returns (uint256 k) {
            launchesOfType[typeSeed % 3]++;
            seenTier[k] = 1;
            ownTier[k] = 1;
            _end();
        } catch {
            _discard();
        }
    }

    // ------------------------------------------------ Graduation

    /// A buy that leaves a coin's price past its Graduation Target.
    function lift(uint256 poolSeed, uint256 actorSeed) external watched {
        uint256 k = _poolStanding(poolSeed, false);
        uint256 amount = t.toCross(k);
        if (amount == 0) return;
        if (_trade(k, _actor(actorSeed), true, true, amount, address(0), 0) && t.atOrAboveTarget(k)) lifts++;
    }

    /// Waits out the hour, or not, and makes the call anyone can make. A coin whose price a call left above its
    /// target an hour ago graduates; any other is refused.
    function recordGraduation(uint256 poolSeed, bool waitTheHour) external watched {
        uint256 k = _poolStanding(poolSeed, true);
        PoolId id = t.idOf(k);
        if (waitTheHour) vm.warp(vm.getBlockTimestamp() + 1 hours);
        _begin();
        try hook.graduate(id) {
            graduations++;
            _end();
        } catch {
            _discard();
            _observe();
        }
    }

    // ------------------------------------------------ the Creator Ladder's key

    /// A raise: three times in four by the ladder key of the moment (or, while nobody holds the role, by the
    /// key that was revoked), otherwise by the Admin, the Keeper, the round key or a stranger. A seed of a
    /// billion or more prefers a coin that has graduated.
    function raise(uint256 poolSeed, uint256 tierSeed, uint256 callerSeed) external watched {
        uint256 k =
            poolSeed >= 1e9 && _graduated.length != 0 ? _graduated[poolSeed % _graduated.length] : _pool(poolSeed);
        PoolId id = t.idOf(k);
        uint8 tier = uint8(bound(tierSeed, 0, 4));
        address ladder = keys.holderOf(StokerKeys.Role.LadderKey);
        address caller = callerSeed % 4 != 3
            ? holderOrFormer(StokerKeys.Role.LadderKey)
            : [
                keys.admin(),
                holderOrFormer(StokerKeys.Role.Keeper),
                holderOrFormer(StokerKeys.Role.RoundKey),
                t.strangerAddr()
            ][(callerSeed / 4) % 4];
        uint8 held = hook.creatorTierOf(id);
        bool wasGraduated = hook.graduationOf(id).graduatedAt != 0;
        bytes32 before = _fingerprint();
        _begin();
        vm.prank(caller);
        try hook.raiseTier(id, tier) {
            raises++;
            ownTier[k] = tier;
            if (caller != ladder || ladder == address(0) || caller == keys.admin() || !wasGraduated) wrongRaiser++;
            if (tier <= held || tier > 3 || hook.creatorTierOf(id) != tier) tierLowered++;
            _closeWindow(before);
            _end();
        } catch {
            _discard();
            _closeWindow(before);
        }
    }

    // ------------------------------------------------ the Tax Vault's calls and the Destinations' work

    /// The Keeper's call. The key is read before the prank: an external call between a prank and its call
    /// takes the prank, and until the review of PR #285 the Keeper never made this one.
    function vaultBurn(uint256 poolSeed, bool letThePriceStand) external watched {
        PoolKey memory key = t.keyOf(_pool(poolSeed));
        address keeper = holderOrFormer(StokerKeys.Role.Keeper);
        if (letThePriceStand) vm.warp(vm.getBlockTimestamp() + 30 days);
        _begin();
        vm.prank(keeper);
        try vault.burn(key) {
            burnPieces++;
            _end();
        } catch {
            _discard();
            _observe();
        }
    }

    function vaultSupport(uint256 poolSeed) external watched {
        PoolKey memory key = t.keyOf(_pool(poolSeed));
        address who = _actor(poolSeed);
        _begin();
        vm.prank(who);
        try vault.addSupport(key) {
            supportPieces++;
            _end();
        } catch {
            _discard();
        }
    }

    function buyForHolders(uint256 poolSeed, bool letThePriceStand) external watched {
        PoolKey memory key = t.keyOf(_rewardPool(poolSeed, true));
        if (letThePriceStand) vm.warp(vm.getBlockTimestamp() + 30 days);
        _begin();
        try vault.buyForHolders(key) {
            holdersBuys++;
            _end();
        } catch {
            _discard();
            _observe();
        }
    }

    /// The holders' part of a Reward Launch, handed to the Distributor. A seed that prefers tries every pool
    /// from its Reward Launch on until one has a part to pass, so the pots fill and a run posts rounds.
    function passHoldersPart(uint256 poolSeed) external watched {
        uint256 pools = t.poolCount();
        uint256 from = _rewardPool(poolSeed, false);
        uint256 tries = _prefers(poolSeed) ? pools : 1;
        for (uint256 i; i < tries; i++) {
            PoolKey memory key = t.keyOf((from + i) % pools);
            _begin();
            try vault.passHoldersPart(key) {
                partsPassed++;
                _end();
                return;
            } catch {
                _discard();
            }
        }
    }

    /// A stranger funds a coin's burn or its Support Liquidity: dust one time in two, more the other.
    function strangerFunds(uint256 poolSeed, uint256 actorSeed, bool burn, uint256 amount) external watched {
        uint256 k = _pool(poolSeed);
        uint256 unit = t.unitOf(k);
        amount = amount % 2 == 0 ? bound(amount, 1, unit / 1e9) : bound(amount, unit / 1e9, unit);
        _begin();
        try t.fundAs(k, _actor(actorSeed), burn, amount) {
            fundings++;
            if (burn) strangersBurn[k] += amount;
            else strangersSupport[k] += amount;
            _end();
        } catch {
            _discard();
        }
    }

    /// Anyone calls any Destination's work for any coin. It must go through only for a coin that names that
    /// Destination, and apply exactly what that coin has earned and had not applied.
    function applyEarnings(uint256 destinationSeed, uint256 poolSeed, uint256 callerSeed) public watched {
        uint256 k = _pool(poolSeed);
        EarningsDestination d = t.destinationAt(destinationSeed % 3);
        PoolKey memory key = t.keyOf(k);
        bool own = hook.termsOf(key.toId()).creatorDestination == address(d);
        uint256 earned = hook.creatorCreditedOf(key.toId());
        uint256 appliedSoFar = d.appliedOf(key.toId());
        // A Destination never applies more than its coin earned: counted here, never left to an underflow.
        if (appliedSoFar > earned) {
            misapplied++;
            return;
        }
        uint256 waiting = earned - appliedSoFar;
        _begin();
        vm.prank(_actor(callerSeed));
        try d.applyEarnings(key) returns (uint256 amount) {
            appliesOfKind[destinationSeed % 3]++;
            if (!own) wrongCoinApplied++;
            if (amount != waiting) misapplied++;
            applied[k] += amount;
            _end();
        } catch {
            _discard();
        }
    }

    /// The same for the coin's own Destination, so the campaign applies often.
    function applyOwn(uint256 poolSeed) external {
        uint256 k = _pool(poolSeed);
        uint256 kind = t.kindOf(k);
        if (kind > 2) return;
        applyEarnings(kind, k, k);
    }

    // ------------------------------------------------ Payout Calls

    /// A Payout Call for every address a Credit can be booked to, by the Keeper or by a stranger. What each
    /// owner is owed and holds together must not change: a Credit is paid to its owner or stays owed to it.
    function payout(bool native, uint256 callerSeed) external watched {
        Currency asset = native ? NATIVE : t.mockCurrency();
        uint256 n = t.ownerCount();
        uint256[] memory before = new uint256[](n);
        for (uint256 i; i < n; i++) {
            address owner = t.ownerAt(i);
            before[i] = hook.creditOf(owner, asset) + t.balanceIn(asset, owner);
        }
        address caller = callerSeed % 2 == 0 ? holderOrFormer(StokerKeys.Role.Keeper) : t.strangerAddr();
        _begin();
        try t.payoutAll(asset, caller) {
            payouts++;
            for (uint256 i; i < n; i++) {
                address owner = t.ownerAt(i);
                if (hook.creditOf(owner, asset) + t.balanceIn(asset, owner) != before[i]) payoutMisdirected++;
            }
            _end();
        } catch {
            _discard();
        }
    }

    /// The issuer of the mock Stock Token blocks or unblocks an address a Credit can be booked to.
    function issuerBlocks(uint256 ownerSeed, bool blocked) external watched {
        t.setBlocked(t.ownerAt(ownerSeed % t.ownerCount()), blocked);
    }

    // ------------------------------------------------ rounds

    /// The leaf of a holder's claim, as the Reward Engine builds it (OpenZeppelin's standard leaf), written
    /// here apart from the contract.
    function _leaf(uint256 number, address coin, address holder, uint256 amount) internal view returns (bytes32) {
        return keccak256(
            bytes.concat(keccak256(abi.encode(block.chainid, address(distributor), coin, number, holder, amount)))
        );
    }

    /// The tree of a round: a leaf for each holder it names, in the holders' order, and where each holder's
    /// leaf sits among them.
    function _tree(uint256 number, address coin, uint256[3] memory leaf)
        internal
        view
        returns (Merkle.Tree memory tree, uint256[3] memory at)
    {
        uint256 n;
        for (uint256 h; h < 3; h++) {
            if (leaf[h] != 0) at[h] = n++;
        }
        bytes32[] memory leaves = new bytes32[](n);
        for (uint256 h; h < 3; h++) {
            if (leaf[h] != 0) leaves[at[h]] = _leaf(number, coin, holders[h], leaf[h]);
        }
        tree = Merkle.build(leaves);
    }

    /// Who posts a root: the round key of the moment; while nobody holds the role, the key that was revoked;
    /// and one time in eight the Guard, the Keeper, the ladder key or a stranger. Only the first may.
    function _poster(uint256 seed) internal view returns (address caller, bool mayPost) {
        if (seed % 8 == 7) {
            return (
                [
                    keys.admin(),
                    holderOrFormer(StokerKeys.Role.Keeper),
                    holderOrFormer(StokerKeys.Role.LadderKey),
                    t.strangerAddr()
                ][(seed / 8) % 4],
                false
            );
        }
        return (holderOrFormer(StokerKeys.Role.RoundKey), keys.holderOf(StokerKeys.Role.RoundKey) != address(0));
    }

    /// A round posted from one of a coin's pots: its Reward Tax's or its Creator earnings', in the Quote Asset
    /// or, where the Payout Asset is the coin, in the coin. Its tree names one, two or three holders. An
    /// honest tree owes its total, split among them; one tree in four of several holders is a false root, as
    /// a stolen round key would post one, owing its whole total to each holder it names.
    function postRound(
        uint256 poolSeed,
        bool earnings,
        bool inTheCoin,
        uint256 holdersSeed,
        uint256 share,
        uint256 shapeSeed
    ) external watched {
        uint256 k;
        address coin;
        Currency asset;
        uint256 available;
        // The pot asked for; or, for a seed that prefers, the first pot of the kind asked for that holds
        // something, in every pool from the seed's on, and then the three other kinds of pot in turn. So a call
        // that asks for a round in the coin finds one wherever a Payout Asset of the coin has filled a pot.
        uint256 pools = t.poolCount();
        uint256 tries = _prefers(poolSeed) ? 4 * pools : 1;
        for (uint256 i; i < tries; i++) {
            k = (poolSeed % pools + i) % pools;
            bool fromEarnings = (i / pools) % 2 == 1 ? !earnings : earnings;
            bool paidInTheCoin = i / pools > 1 ? !inTheCoin : inTheCoin;
            coin = t.coinOf(k);
            asset = paidInTheCoin ? Currency.wrap(coin) : t.quoteOf(k);
            available =
                fromEarnings ? distributor.earningsAvailableOf(coin, asset) : distributor.availableOf(coin, asset);
            if (available != 0) {
                earnings = fromEarnings;
                break;
            }
        }
        if (available == 0) return;

        Round memory r;
        (r.pool, r.earnings, r.asset, r.postedAt) = (k, earnings, asset, vm.getBlockTimestamp());
        // Whom the tree names, by the seed's three low bits; one holder alone when the pot holds too little.
        uint256 mask = holdersSeed % 7 + 1;
        uint256 named = (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1);
        if (available < named) (mask, named) = (1, 1);
        r.total = bound(share, named, available);
        bool falseRoot = named > 1 && shapeSeed % 4 == 0;
        uint256 left = r.total;
        uint256 toName = named;
        for (uint256 h; h < 3; h++) {
            if (mask & (1 << h) == 0) continue;
            toName--;
            uint256 part = toName == 0 ? left : r.total / named;
            left -= part;
            r.leaf[h] = falseRoot ? r.total : part;
        }
        uint256 number = distributor.roundCount() + 1;
        (Merkle.Tree memory tree,) = _tree(number, coin, r.leaf);
        bytes32 root = Merkle.root(tree);
        (address caller, bool mayPost) = _poster(shapeSeed / 4);

        bytes32 before = _fingerprint();
        bool posted;
        _begin();
        vm.prank(caller);
        if (earnings) {
            try distributor.postEarningsRoot(number, coin, asset, root, r.total) {
                posted = true;
            } catch {}
        } else {
            try distributor.postRoot(number, coin, asset, root, r.total) {
                posted = true;
            } catch {}
        }
        if (!posted) {
            _discard();
            _closeWindow(before);
            return;
        }
        if (!mayPost) wrongPoster++;
        roundsPosted++;
        if (falseRoot) falseRootsPosted++;
        _rounds.push(r);
        _closeWindow(before);
        _end();
    }

    /// A root that owes one unit more than its own pot holds unreserved, whatever the coin's other pot or
    /// another coin's holds. It must be refused.
    function postBeyondThePot(uint256 poolSeed, bool earnings) external watched {
        uint256 k = _pool(poolSeed);
        address coin = t.coinOf(k);
        Currency asset = t.quoteOf(k);
        uint256 own = earnings ? distributor.earningsAvailableOf(coin, asset) : distributor.availableOf(coin, asset);
        uint256 number = distributor.roundCount() + 1;
        bytes32 root = _leaf(number, coin, holders[0], own + 1);
        address roundKey = holderOrFormer(StokerKeys.Role.RoundKey);
        vm.prank(roundKey);
        if (earnings) {
            try distributor.postEarningsRoot(number, coin, asset, root, own + 1) {
                potMixups++;
            } catch {}
        } else {
            try distributor.postRoot(number, coin, asset, root, own + 1) {
                potMixups++;
            } catch {}
        }
    }

    /// The Guard cancels a round by `cancelRoot`, or, one time in three, a range by `cancelRoots`, which may
    /// reach past the last round; one time in four somebody else tries. Exactly the rounds of the range still
    /// inside their Round Delay are cancelled, the call says how many, and nothing no key may move moves.
    function cancel(uint256 roundSeed, uint256 callerSeed, uint256 rangeSeed) external watched {
        if (_rounds.length == 0) return;
        uint256 first = roundSeed % _rounds.length + 1;
        // A seed of a billion or more prefers a round still inside its delay, three times in four.
        if (roundSeed >= 1e9 && rangeSeed % 16 < 12) {
            for (uint256 j; j < _rounds.length; j++) {
                uint256 c = (first - 1 + j) % _rounds.length;
                if (_cancellable(_rounds[c])) {
                    first = c + 1;
                    break;
                }
            }
        }
        bool range = rangeSeed % 3 == 0;
        uint256 last = range ? first + (rangeSeed / 3) % (_rounds.length + 2) : first;
        uint256 top = last < _rounds.length ? last : _rounds.length;
        address guard = keys.admin();
        address caller = callerSeed % 4 != 3
            ? guard
            : [
                holderOrFormer(StokerKeys.Role.RoundKey), holderOrFormer(StokerKeys.Role.Keeper), t.strangerAddr()
            ][(callerSeed / 4) % 3];
        uint256 expected;
        for (uint256 n = first; n <= top; n++) {
            if (_cancellable(_rounds[n - 1])) expected++;
        }

        bytes32 before = _fingerprint();
        bool went;
        uint256 done;
        vm.prank(caller);
        if (range) {
            try distributor.cancelRoots(first, last) returns (uint256 cancelled) {
                (went, done) = (true, cancelled);
            } catch {}
        } else {
            try distributor.cancelRoot(first) {
                (went, done) = (true, 1);
            } catch {}
        }
        if (!went) {
            // The Guard is never refused a round still inside its delay, nor a range.
            if (caller == guard && (range || expected == 1)) roundMisbehaved++;
            _closeWindow(before);
            return;
        }
        if (caller != guard) keyMovedSomething++;
        if (done != expected) roundMisbehaved++;
        for (uint256 n = first; n <= top; n++) {
            Round storage r = _rounds[n - 1];
            if (_cancellable(r)) {
                r.cancelled = true;
                roundsCancelled++;
                if (r.paidSum != 0) roundMisbehaved++;
            }
            if (distributor.roundOf(n).cancelled != r.cancelled) roundMisbehaved++;
        }
        if (range) rangeCancels++;
        _closeWindow(before);
    }

    function _payable(Round storage r) internal view returns (bool) {
        return vm.getBlockTimestamp() >= r.postedAt + distributor.ROUND_DELAY();
    }

    function _cancellable(Round storage r) internal view returns (bool) {
        return !r.cancelled && !_payable(r);
    }

    /// Whether a round still has a claim that would pay: not cancelled, a holder it names unpaid, and room
    /// under its total.
    function _owes(Round storage r) internal view returns (bool) {
        if (r.cancelled) return false;
        for (uint256 h; h < 3; h++) {
            if (r.leaf[h] != 0 && !r.paidTo[h] && r.paidSum + r.leaf[h] <= r.total) return true;
        }
        return false;
    }

    /// A stranger pushes claims in one call, and the call is held to the rounds' own books whatever it names.
    /// A seed of a billion or more prefers a round that still owes, three times in four; the fourth time, and
    /// for a smaller seed, the call names its round exactly, so a round that is paid, cancelled or still inside
    /// its delay is claimed too, and must be refused by name or pay nothing.
    ///
    /// The call carries, by `shapeSeed`: every claim of the round; the same with its first claim repeated;
    /// one holder's claim alone; or one holder's claim with the same holder's claim on another round in the
    /// same asset, which the Distributor pays as one payment. What must happen is worked out first from this
    /// campaign's books, in the order the Distributor reads the claims: a claim on a cancelled round, or on
    /// one inside its Round Delay, or one that would take a round past its total reverts the whole call by its
    /// name; a claim paid already is passed over; every other claim pays its holder its leaf, from its own
    /// round's pot, and from no other.
    function claim(uint256 roundSeed, bool waitOutTheDelay, uint256 shapeSeed) external watched {
        if (_rounds.length == 0) return;
        uint256 i = roundSeed % _rounds.length;
        if (roundSeed >= 1e9 && shapeSeed % 16 < 12) {
            for (uint256 j; j < _rounds.length; j++) {
                uint256 c = (i + j) % _rounds.length;
                if (_owes(_rounds[c])) {
                    i = c;
                    break;
                }
            }
        }
        if (waitOutTheDelay) vm.warp(vm.getBlockTimestamp() + distributor.ROUND_DELAY());
        (Distributor.Claim[] memory batch, uint256[] memory of_, uint256[] memory to_) = _batch(i, shapeSeed);
        _claimAndCheck(batch, of_, to_, _actor(shapeSeed));
        _observe();
    }

    /// The claims of one call, with the round (by its place in `_rounds`) and the holder of each.
    function _batch(uint256 i, uint256 shapeSeed)
        internal
        view
        returns (Distributor.Claim[] memory batch, uint256[] memory of_, uint256[] memory to_)
    {
        Round storage r = _rounds[i];
        uint256 shape = shapeSeed % 4;
        uint256[3] memory named;
        uint256 count;
        for (uint256 h; h < 3; h++) {
            if (r.leaf[h] != 0) named[count++] = h;
        }
        batch = new Distributor.Claim[](5);
        of_ = new uint256[](5);
        to_ = new uint256[](5);
        uint256 n;
        if (shape < 2) {
            for (uint256 c; c < count; c++) {
                (batch[n], of_[n], to_[n]) = (_claimOf(i, named[c]), i, named[c]);
                n++;
                // The first claim again, straight after itself.
                if (shape == 1 && c == 0) {
                    (batch[n], of_[n], to_[n]) = (batch[0], i, named[0]);
                    n++;
                }
            }
        } else {
            uint256 h = named[(shapeSeed / 4) % count];
            (batch[n], of_[n], to_[n]) = (_claimOf(i, h), i, h);
            n++;
            if (shape == 3) {
                // The same holder's claim on the next round that may pay in the same asset, if there is one.
                for (uint256 step = 1; step < _rounds.length; step++) {
                    uint256 j = (i + step) % _rounds.length;
                    Round storage other = _rounds[j];
                    if (
                        other.leaf[h] == 0 || other.cancelled || !_payable(other)
                            || Currency.unwrap(other.asset) != Currency.unwrap(r.asset)
                    ) continue;
                    (batch[n], of_[n], to_[n]) = (_claimOf(j, h), j, h);
                    n++;
                    break;
                }
            }
        }
        assembly ("memory-safe") {
            mstore(batch, n)
            mstore(of_, n)
            mstore(to_, n)
        }
    }

    function _claimOf(uint256 i, uint256 h) internal view returns (Distributor.Claim memory) {
        Round storage r = _rounds[i];
        (Merkle.Tree memory tree, uint256[3] memory at) = _tree(i + 1, t.coinOf(r.pool), r.leaf);
        return
            Distributor.Claim({round: i + 1, holder: holders[h], amount: r.leaf[h], proof: Merkle.proof(tree, at[h])});
    }

    /// What a call of claims must do, worked out from the rounds' books before it is made.
    struct Expected {
        bytes4 refusal; // the name the whole call must revert with, or none
        bool[] pays; // which of its claims pay
        uint256[3] toHolder; // what each holder must receive
        uint256 passedOver; // claims paid already
    }

    function _expect(uint256[] memory of_, uint256[] memory to_) internal view returns (Expected memory e) {
        e.pays = new bool[](of_.length);
        for (uint256 c; c < of_.length; c++) {
            Round storage r = _rounds[of_[c]];
            if (r.cancelled) {
                e.refusal = Distributor.RoundCancelled.selector;
                return e;
            }
            if (!_payable(r)) {
                e.refusal = Distributor.RoundDelay.selector;
                return e;
            }
            // What the claims before it in this call have already taken of the same round, and whether one
            // of them was this very claim.
            uint256 taken;
            bool repeated;
            for (uint256 p; p < c; p++) {
                if (!e.pays[p] || of_[p] != of_[c]) continue;
                taken += r.leaf[to_[p]];
                if (to_[p] == to_[c]) repeated = true;
            }
            if (r.paidTo[to_[c]] || repeated) {
                e.passedOver++;
                continue;
            }
            if (r.paidSum + taken + r.leaf[to_[c]] > r.total) {
                e.refusal = Distributor.RoundTotalExceeded.selector;
                return e;
            }
            e.pays[c] = true;
            e.toHolder[to_[c]] += r.leaf[to_[c]];
        }
    }

    /// The two pots of a claim's coin in the round's asset, and what the three holders hold of it.
    function _potsOf(uint256 i) internal view returns (uint256 taxPot, uint256 earningsPot) {
        address coin = t.coinOf(_rounds[i].pool);
        return (distributor.potOf(coin, _rounds[i].asset), distributor.earningsPotOf(coin, _rounds[i].asset));
    }

    function _claimAndCheck(
        Distributor.Claim[] memory batch,
        uint256[] memory of_,
        uint256[] memory to_,
        address caller
    ) internal {
        Expected memory e = _expect(of_, to_);
        // Every claim of one call is in one asset: a second round is added only when its asset is the first's.
        Currency asset = _rounds[of_[0]].asset;
        uint256[3] memory held;
        for (uint256 h; h < 3; h++) {
            held[h] = t.balanceIn(asset, holders[h]);
        }
        uint256 last = of_[of_.length - 1];
        (uint256 taxPot, uint256 earningsPot) = _potsOf(of_[0]);
        (uint256 otherTaxPot, uint256 otherEarningsPot) = _potsOf(last);

        bool went;
        bytes4 why;
        vm.prank(caller);
        try distributor.claim{gas: 3_000_000}(batch) {
            went = true;
        } catch (bytes memory reason) {
            if (reason.length >= 4) why = bytes4(reason);
        }

        if (!went) {
            // Refused by the name the round's book gives, or the call misbehaved; nothing moved either way.
            if (e.refusal == bytes4(0) || why != e.refusal) roundMisbehaved++;
            else if (why == Distributor.RoundCancelled.selector) claimsRefusedCancelled++;
            else if (why == Distributor.RoundDelay.selector) claimsRefusedInDelay++;
            else claimsStoppedAtTotal++;
            return;
        }
        // It went through: it had to, and each holder received exactly what its claims owed it.
        if (e.refusal != bytes4(0)) roundMisbehaved++;
        for (uint256 h; h < 3; h++) {
            // Compared before it is subtracted: a balance that fell would underflow, undo this call and hide.
            uint256 holds = t.balanceIn(asset, holders[h]);
            if (holds < held[h] || holds - held[h] != e.toHolder[h]) roundMisbehaved++;
        }
        claimsPassedOver += e.passedOver;
        uint256 paidNow;
        for (uint256 c; c < of_.length; c++) {
            if (!e.pays[c]) continue;
            Round storage r = _rounds[of_[c]];
            uint256 amount = r.leaf[to_[c]];
            if (r.paidSum == 0) {
                roundsPaid++;
                if (r.earnings) earningsRoundsPaid++;
                if (Currency.unwrap(r.asset) == t.coinOf(r.pool)) coinRoundsPaid++;
            }
            r.paidTo[to_[c]] = true;
            r.paidSum += amount;
            paid[r.pool][r.earnings][r.asset] += amount;
            paidNow++;
        }
        claimsPaid += paidNow;
        if (of_.length > 1) batchesOfSeveral++;
        // Each round's own pot fell by what that round paid, and its coin's other pot by nothing.
        _checkPots(of_[0], taxPot, earningsPot, of_, to_, e);
        if (last != of_[0]) _checkPots(last, otherTaxPot, otherEarningsPot, of_, to_, e);
    }

    /// The pots of round `i`'s coin, against what this call's claims on that coin's rounds paid from each.
    function _checkPots(
        uint256 i,
        uint256 taxPot,
        uint256 earningsPot,
        uint256[] memory of_,
        uint256[] memory to_,
        Expected memory e
    ) internal {
        uint256 pool = _rounds[i].pool;
        uint256 fromTax;
        uint256 fromEarnings;
        for (uint256 c; c < of_.length; c++) {
            Round storage r = _rounds[of_[c]];
            if (!e.pays[c] || r.pool != pool) continue;
            if (r.earnings) fromEarnings += r.leaf[to_[c]];
            else fromTax += r.leaf[to_[c]];
        }
        (uint256 taxNow, uint256 earningsNow) = _potsOf(i);
        // A pot only falls by a claim. One that rose is counted, never left to an underflow that would undo
        // this call and hide it.
        if (
            taxNow > taxPot || earningsNow > earningsPot || taxPot - taxNow != fromTax
                || earningsPot - earningsNow != fromEarnings
        ) potMixups++;
    }

    // ------------------------------------------------ the Creator Lock

    /// The Creator claims a lock; one time in four the Admin, a server key or a stranger tries. A seed of a
    /// billion or more prefers a coin that has graduated, and may wait out a week first.
    function claimLock(uint256 poolSeed, uint256 callerSeed, bool waitAWeek) external watched {
        uint256 k =
            poolSeed >= 1e9 && _graduated.length != 0 ? _graduated[poolSeed % _graduated.length] : _pool(poolSeed);
        address lock = t.lockOf(k);
        if (lock == address(0)) return;
        if (waitAWeek) vm.warp(vm.getBlockTimestamp() + 7 days);
        address creator = t.creatorAddr();
        address caller = callerSeed % 4 != 3
            ? creator
            : [
                keys.admin(),
                holderOrFormer(StokerKeys.Role.Keeper),
                holderOrFormer(StokerKeys.Role.LadderKey),
                t.strangerAddr()
            ][(callerSeed / 4) % 4];
        IERC20 coin = IERC20(t.coinOf(k));
        uint256 held = coin.balanceOf(creator);
        bool wasGraduated = hook.graduationOf(t.idOf(k)).graduatedAt != 0;
        vm.prank(caller);
        try StokerCreatorLock(lock).claim() returns (uint256 amount) {
            lockClaims++;
            lockClaimed[k] += amount;
            if (caller != creator || !wasGraduated || coin.balanceOf(creator) != held + amount) lockBreached++;
        } catch {}
        _observe();
    }

    // ------------------------------------------------ the Admin's calls and the server keys

    /// A write of the Quote Registry by the Admin of the moment: a routine start price, a scheduled change, a
    /// withdrawal, a delisting or a new Listing. The first four name the asset no coin is paired with or one of
    /// the two that coins are, a delisting among them: coins launched on a delisted asset trade on, and it
    /// comes back only by a scheduled change. Nothing no key may move moves, and no launched coin's terms change.
    function adminWritesTheRegistry(uint256 which, uint256 assetSeed, int256 tickSeed) external watched {
        address other = t.otherQuoteAddr();
        address asset = [other, address(0), Currency.unwrap(t.mockCurrency())][assetSeed % 3];
        int24 current = registry.listingOf(asset).startTick;
        int24 tick = current + int24(bound(tickSeed, -10, 10)) * 200;
        (int24 startTick, uint16 multiple, uint16 capBps) = t.listingFigures();
        address admin = keys.admin();
        // An asset never listed before, as a Listing must be.
        address fresh = address(uint160(uint256(keccak256(abi.encode("a new Listing", listings)))));
        bytes32 before = _fingerprint();
        vm.startPrank(admin);
        which = which % 5;
        if (which == 0) {
            try registry.writeStartPrice(asset, tick) {
                adminWrites++;
            } catch {}
        } else if (which == 1) {
            try registry.scheduleChange(asset, tick, uint16(bound(assetSeed, 2, 40)), uint16(assetSeed % 501)) {
                adminWrites++;
            } catch {}
        } else if (which == 2) {
            try registry.withdrawChange(asset) {
                adminWrites++;
            } catch {}
        } else if (which == 3) {
            try registry.delist(asset) {
                adminWrites++;
                if (asset != other) pairedDelists++;
            } catch {}
        } else {
            try registry.list(fresh, startTick, multiple, capBps) {
                adminWrites++;
                listings++;
            } catch {}
        }
        vm.stopPrank();
        _closeWindow(before);
    }

    /// The Admin and a server key, by `mode`: three times in five the key is replaced by its two steps; once
    /// it is revoked at once and another appointed in the same call; and once it is revoked and its role left
    /// vacant. A vacant role is filled by the next call here, whatever role that call names, so a campaign is
    /// not left for long without a round key or a ladder key. While a role is vacant the key that held it goes
    /// on trying, and is refused.
    function adminRotatesAKey(uint256 roleSeed, uint256 spareSeed, uint256 mode) external watched {
        StokerKeys.Role role = StokerKeys.Role(roleSeed % 3);
        for (uint256 r; r < 3; r++) {
            if (keys.holderOf(StokerKeys.Role(r)) == address(0)) role = StokerKeys.Role(r);
        }
        address holder = keys.holderOf(role);
        address admin = keys.admin();
        bytes32 before = _fingerprint();
        if (mode % 5 == 4 && holder != address(0)) {
            vm.prank(admin);
            keys.revokeKey(role);
            _former[role] = holder;
            revokes++;
            _closeWindow(before);
            return;
        }
        address next = spares[spareSeed % spares.length];
        // No address holds two roles: the deployment's gate refuses it, and the campaign keeps to it. Nor is
        // a key that was revoked, and still tries its old role's calls, given another role.
        for (uint256 r; r < 3; r++) {
            if (holderOrFormer(StokerKeys.Role(r)) == next) return;
        }
        vm.startPrank(admin);
        if (mode % 5 == 3 && holder != address(0)) keys.revokeKey(role);
        keys.proposeKey(role, next);
        vm.stopPrank();
        vm.prank(next);
        keys.acceptKey(role);
        keyRotations++;
        _closeWindow(before);
    }

    /// The Admin hands itself over, by its two steps, between its two addresses. The platform's share of every
    /// later fee is booked to the new one; what the old one was owed stays owed to it.
    function adminHandsOver() external watched {
        address current = keys.admin();
        address next = current == t.adminTwoAddr() ? t.ownerAt(1) : t.adminTwoAddr();
        bytes32 before = _fingerprint();
        vm.prank(current);
        keys.proposeAdmin(next);
        vm.prank(next);
        keys.acceptAdmin();
        adminHandovers++;
        _closeWindow(before);
    }

    // ------------------------------------------------ removing liquidity

    /// What a removal attempt came to: refused by the hook, by name, or it counts against an invariant.
    function _note(uint8 outcome) internal {
        if (outcome == 1) liquidityRemoved++;
        else if (outcome == 2) removalsNotRefusedByName++;
    }

    /// Code at the factory's own address tries to remove part or all of a Seed Position, or to poke it with
    /// nothing, which v4 counts as a removal too; then a stranger's code names the same range.
    function removeSeed(uint256 poolSeed, uint256 liquiditySeed) external watched {
        uint256 k = _pool(poolSeed);
        (int24 lower, int24 upper) = t.seedRangeOf(k);
        uint256 liquidity = liquiditySeed % 3 == 0 ? 0 : bound(liquiditySeed, 1, t.seedNow(k));
        removalsTried++;
        _note(t.removeAs(factory, k, lower, upper, liquidity));
        strangersRemovals++;
        _note(t.removeAsStranger(k, lower, upper, liquidity));
    }

    /// The same at the Tax Vault's address, for a Support Liquidity position it holds, and by a stranger.
    function removeSupport(uint256 spotSeed, uint256 liquiditySeed) external watched {
        if (_spots.length == 0) return;
        Spot memory s = _spots[spotSeed % _spots.length];
        uint128 has = t.supportNow(s.pool, s.lower, s.upper);
        uint256 liquidity = liquiditySeed % 3 == 0 ? 0 : bound(liquiditySeed, 1, has);
        removalsTried++;
        _note(t.removeAs(address(vault), s.pool, s.lower, s.upper, liquidity));
        strangersRemovals++;
        _note(t.removeAsStranger(s.pool, s.lower, s.upper, liquidity));
    }

    // ------------------------------------------------ time

    /// Seconds, most often; sometimes the Graduation Hold's hour, the deployment's Round Delay or a lock's week.
    function wait(uint256 seed) external watched {
        uint256 kind = seed % 8;
        uint256 span =
            kind < 5 ? bound(seed / 8, 1, 600) : kind == 5 ? 1 hours : kind == 6 ? distributor.ROUND_DELAY() : 8 days;
        vm.warp(vm.getBlockTimestamp() + span);
    }
}
