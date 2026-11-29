# The gate before any contract reaches a live chain (#251)

Stoker's EVM contracts have not been audited by an independent firm: the owner decided against an audit on 2026-11-22 (ADR 0030), and that decision is not reopened here.
This file is the report of what stands in its place, and of what that does not cover.
It was written by the agent of lane `evm-gate` on 2026-11-27, for the tree that carries it; the owner reads it before anything is deployed to a live chain.
It was reworked on 2026-11-28 for three things: the Round Delay became a deployment's setting (sections 1 and 4), the whole-set campaign was rebuilt after the main session's review found it proved less than section 3 said, and the gate's own Slither step turned out to pass findings it claimed to fail (section 5).

It has five parts: the security standards' pre-deployment gate, the v4 hooks safety checklist scored for the finished set, the invariant campaign over the whole set, the checks of a deployment, and static analysis.
The last section says plainly what none of them proves.

## 1. The pre-deployment gate

The gate is the security standards repository's own (`gate/check.py`, pinned in `script/deps.sh` at `96a6eb8`), run with Robinhood Chain's profile (`robinhood-4663`) in strict mode, where an unanswered item fails.
CI's `contracts` job runs it on every push through `script/gate.sh`, after the build and the tests.

| | Items |
| --- | ---: |
| Pass | 42 |
| Waived, each with its reason | 18 |
| Not applicable (Hardhat's) | 3 |
| Unanswered | 0 |
| Fail | 0 |

Of the 42 that pass, 19 are checked by the gate itself against the sources and the build, and 23 are attested.

**Who attested.**
The standards say an attested item is a signature, worth having because a person puts their name to it.
No person has yet: each of the 23 was answered by the agent from the code, a named test or an ADR, and the answer says which.
They are in `.evm-standards.json`, one sentence or two each, and the owner's reading of them is the signature the gate asks for.

**What the gate checks itself** (19): no `tx.origin`; no `ecrecover`; explicit visibility enforced by solhint; no `unchecked` block; no bare `transfer` or `send` of value; no `block.number` in `src` (the profile says it is not a counter on this chain, where it is an estimate of the parent chain's block); no `prevrandao`, `difficulty` or `blockhash`; no `address(this).balance` as accounting; a pinned pragma in every source; an explicit `evm_version`; warnings denied; the profile complete; Slither's and the invariant campaigns' results recorded by the run; the four property mixins inherited and run (access control, rounding direction, conservation, solvency); and a multiplier change simulated (below).

**The waivers** (18), which are where the contracts depart from the standard, each by a decision already taken or for a stated reason:

| Item | Why it is waived |
| --- | --- |
| Privileged roles are multisig | The Admin is one hardware wallet and the three server keys are single keys, by ADR 0030. Each key's reach is bounded in the contracts, and one device and one sheet of paper stand behind every cold power. |
| Proxy hazards | Nothing is proxied. |
| A circuit breaker | There is no pause anywhere, by ADR 0030, so nothing can trap a sale, a Payout Call or a claim. A defect found after launch cannot be paused either. |
| Value at risk is capped | Nothing caps it and nothing was decided. The owner's to decide before mainnet whether to start with few Listings. |
| Checks, effects, interactions without exception | Not without exception: where a write follows a call, the call is the PoolManager's, a contract of ours or the listed Quote Asset's, behind a transient guard. Where control passes to someone else's address the state is written first. |
| `nonReentrant` on every entry point | The guards are transient flags on every entry point that hands control away; entry points that call only our own views carry none. |
| Pull over push | Credits and holder rewards are pushed by a call anyone can make, by ADR 0025 and 0029, each payment isolated so a refusal stops nobody; an owner may always pull. |
| No EOA detection | The one `extcodesize` is SafeERC20's own check on the asset being paid, never on a person. |
| Four oracle items | No contract reads an oracle or any outside price. |
| A slippage bound and a deadline on every swap-shaped function | A trader's are the router's. The Tax Vault's own buys carry neither: a capped piece, an interval and the Reference Price bound them instead. |
| Coverage near 100% | Not measured; guard-removal runs stand in for it. |
| An external audit | The owner's decision. |
| A bug bounty | None exists, and none is decided. |
| Monitoring of invariant drift | The API's two alarms are not built (#254, #255); the runbook makes them a condition of mainnet. |
| A security contact | None is published yet (#256). |

**The multiplier.**
The profile's sharpest warning is the ERC-8056 multiplier of a Stock Token: it is exactly 1 at launch, so code that applies it wrongly gives the right answer in every test until the first corporate action.
The contracts are on the safe side of it by reading no price and no multiplier at all.
`test/unit/Multiplier.t.sol` moves the multiplier tenfold, before the trades and between a trade and its payments, with every contract of ours forbidden the reading: every Credit, tax, piece, pot and payment is the same to the unit, and no runtime carries the multiplier's selector or a price feed's.
It does not test a pricing module against a second source, as the standards' own property does, because the contracts have none; what the site shows of a Stock Token's amount is the stack's.

**Two limits the clock leaves, both accepted and both the owner's to know.**
A sequencer outage stops every call alike, so nothing is lost in one, but the clock runs on.
A coin whose price was left above its Graduation Target just before an outage of an hour graduates when the chain resumes, with nobody having been able to sell into the hold.
A Round Root's Round Delay also runs through an outage: one posted just before a long outage leaves the Guard less time, and after an outage as long as the delay (a day, on a live chain) none, with the claim and the cancel racing in the first blocks.

**The Round Delay is a deployment's setting, and the gate is what keeps mainnet's at 24 hours.**
Until 2026-11-28 the delay was a constant of the Distributor's source, 24 hours on any chain.
The owner asked for a testnet that does not wait a day, so the Distributor now takes its delay in its constructor and keeps it immutable; it refuses one under a minute or over 30 days, and knows nothing of what chain it is on.
A Distributor deployed with five minutes would give the Guard five minutes, for good.
What stands between that and a live chain is section 4's check, made in the deployment's simulation before a transaction is sent and again on the chain: a chain whose settings file says `"live": true` is held to the decided 86,400 seconds whatever its file says.
The file's own word, `live`, is what decides, and `test/unit/DeploymentGate.t.sol` holds Robinhood Chain's file to saying it and to carrying 86,400.

## 2. The v4 hooks safety checklist, scored for the finished set

Scored against the v4 hooks knowledge base's `research/notes/05-safety-checklist.md`, rounding up where unsure, as it asks.
Tiers: Low 0 to 6, Medium 7 to 17, High 18 to 33.
The checklist has no tier in which an audit is optional.

| Dimension | Range | The hook | The Tax Vault | The spike's hook | What the grilling expected |
| --- | --- | ---: | ---: | ---: | ---: |
| Complexity | 0-5 | 4 | 4 | 4 | 3 |
| Custom math | 0-5 | 2 | 2 | 1 | 1 |
| External dependencies | 0-3 | 1 | 1 | 1 | 1 |
| External liquidity exposure | 0-3 | 2 | 3 | 3 | 1 |
| TVL potential | 0-5 | 2 | 2 | 2 | 2 |
| Team maturity | 0-3 | 3 | 3 | 3 | 3 |
| Upgradeability | 0-3 | 0 | 0 | 0 | 0 |
| Autonomous parameter updates | 0-3 | 1 | 0 | 0 | 0 |
| Price impacting behaviour | 0-3 | 3 | 3 | 3 | 2 |
| **Total** | 0-33 | **18** | **18** | **17** | **13** |

**The hook: 18, High, one above the 17 each slice carried.**
Item by item:

- **Complexity, 4.**
  Six callbacks and both returns-delta flags; four fees (the Platform Fee, a Referrer Fee, a tax, the Opening Fee) in four branches by swap type; a schedule that falls with time; a Graduation Hold judged once a transaction through a transient flag; a Reference Price followed before every swap; three Creator Tiers; and two payout modes over three kinds of unlock.
  Every slice left this at the 3 it was given when the hook was a third of its size, each adding one thing and judging that one thing small.
  Read whole, the finished hook branches at least as much as the Tax Vault, which the same README scores 4, so it is 4 here.
  Read as 3 the total is 17, the top of Medium; either way nothing changes in what the checklist asks, which is an audit.
- **Custom math, 2.**
  Basis-point fees rounded up, a net amount's fee over the combined rate, the Opening Fee's straight line and its one rounding of a combined rate, and the Reference Price's rate-limited follower in sixty-thousandths of a tick.
  No curve: the pool's price is Uniswap's own.
- **External dependencies, 1.**
  No oracle.
  A Quote Asset's issuer can block, pause, burn from the PoolManager and upgrade; the keys it reads are ours.
- **External liquidity exposure, 2.**
  The hook holds every unpaid Credit as ERC-6909 claims in the PoolManager: funds owed to Creators, referrers and the platform.
  It holds no ERC-20, no position, and the native asset only inside a Payout Call.
- **TVL potential, 2.**
  Assumed $1M to $5M across all pools; scored again when real value reaches $1M.
- **Team maturity, 3.**
  No prior audited production deployment.
- **Upgradeability, 0.**
  No proxy, no owner, no setter.
- **Autonomous parameter updates, 1.**
  Two live inputs a key can change: where the platform's later share is booked follows the Admin's two-step handover, and the ladder key raises a graduated coin's Creator share, upward, twice at most, to shares fixed at its launch, with an event.
- **Price impacting behaviour, 3.**
  A fee on every swap, and in a Launch's first 20 seconds fees of up to 99% of a buy.

**The Tax Vault: 18, High**, as its slice left it: complexity 4 (six public calls, four kinds of unlock, each piece split between two sources), custom math 2 (the cap's virtual reserve at the lower of two prices, a one-sided amount's liquidity, the range's rounding), external dependencies 1, exposure 3 (every Support Liquidity position for good, and every unspent tax as claims), TVL 2, team 3, upgradeability 0, autonomous parameter updates 0, price impact 3 (it buys the coin and adds liquidity in the coin's own pool, capped and spaced, never inside a swap).

**The grilling expected 13**, by moving the burn, the liquidity and the pot out of the hook.
The move happened, and the hook then grew by what the grilling itself added (the Graduation Hold, the Opening Fee) and by what the reviews found necessary (the Reference Price, the native Payout Call's second mode, the ladder's gate).
The same funds sit in two contracts of ours, each now scoring what the spike's one hook did.

**The rest of the set**, on the same scale, none of them a hook: the Distributor 13, the factory 13, the Quote Registry and the keys 9, the three Destinations 7, a Creator Lock 5.
The factory was not scored before: complexity 2 (one launch path, the terms' steps checked, a lock deployed, the seed placed and a First Buy made in one unlock), custom math 1 (the Graduation Target's square root, v4's own liquidity arithmetic), external dependencies 1 (the Quote Asset and its permit), exposure 3 (it owns every Seed Position for good), TVL 2, team 3, upgradeability 0, autonomous parameter updates 0, price impact 2 (it sets every pool's opening price from a Listing and makes the First Buy).

### The two hard stops the set meets

The checklist names six conditions under which a hook is not to ship without a real audit, and says they are not judgement calls.
The set meets two of them.

1. **It holds other people's liquidity and funds, for good.**
   The factory holds every coin's Seed Position and the Tax Vault every Support Liquidity position, and neither has code that removes one; the hook holds every unpaid Credit; the Distributor holds every holder's unpaid reward.
   Nothing is lent on or forwarded to another protocol.
2. **It may hold more than about $1M.**
   That is the TVL score it gives itself, across all pools.

It ships past both by the owner's decision (ADR 0030), and this is the figure that stands beside that decision.

The other four it does not meet.
There is no custom curve and no math that sets a price: the fees are taken beside Uniswap's own swap.
There is no NoOp swap: a swap whose fees would take its whole specified amount reverts, and a buy always keeps at least 1% of itself; in a Launch's first second that is close to the line, for one second, by ADR 0026.
No oracle and no outside price is read: the hook reads its own pool's price to keep the Reference Price.
Nothing is upgradeable.

## 3. The invariant campaign over the whole set

`test/invariant/WholeSet.invariant.t.sol` is one campaign over the nine contracts deployed by the very code `script/Deploy.s.sol` broadcasts, from Robinhood Chain's own settings file, and passed through the deployment's own checks.
The seven per-slice campaigns beside it stay; each proves one slice against a fixture of its own.

The campaign was reworked on 2026-11-28, after the main session's review of PR #285 found six places where it proved less than this section said.
What follows is the campaign as it is now; the six findings and what was done about each are listed further down, with what each run reaches, the guard-removal run and, said plainly, what the campaign still does not prove.

Ten coins at most, of all three types, in the three pool kinds, naming each kind of Creator Earnings Destination, four with a Creator Lock.
The handler's 29 calls trade in all four kinds of swap, launch each type, lift prices across Graduation Targets and record Graduation, raise tiers as the ladder key and as everyone else, make every call of the Tax Vault and the Destinations, pay Credits, post rounds from either pot in the Quote Asset or the coin for one, two or three holders (false roots among them), cancel them one at a time and by range, push claims one and several to a call on rounds that may pay and on rounds that must not, claim locks, write the registry (a new Listing and the delisting of an asset coins are paired with among the writes), rotate keys, revoke one and leave its role vacant, hand the Admin over, block addresses, try to remove liquidity from the factory's and the vault's own addresses and from a stranger's, and wait.

| Invariant | What it holds |
| --- | --- |
| `invariant_liquidityNeverLeaves` | Every Seed Position is what its launch placed and every Support Liquidity position what was added; no removal went through, tried by code that takes what a removal returns; and every attempt, the owner's code's and a stranger's, was refused by the hook by its name. |
| `invariant_aCreatorTierNeverFalls` | A tier is 1 to 3, never fell, and is the one the campaign's own last raise left; only the ladder key of the moment raised, never the Admin, never a key that was revoked, never before Graduation; Graduation was recorded an hour after a call first left the price at the target, and never changed. |
| `invariant_aRoundNeverPaysMoreThanItsCoinsPot` | Each of a coin's pots is what reached it less what its own rounds paid; no root owed more than its own pot held; no round paid past its total. Every claim did what its round's own book says: one inside the Round Delay, on a cancelled round or past a false root's total was refused by its name, one paid already was passed over and paid nothing, and every other paid its holder exactly its leaf from its own round's pot. The Distributor's record of each round (its total, what it paid, whether it is cancelled, which holder is paid) is the campaign's. What each pot has free for a new root is the pot less what its live rounds still hold, by the campaign's own book of them. Only the round key of the moment posted. |
| `invariant_theCreditsOfAFeeSumToTheFee` | Around every trader's swap each owner's Credit moved by its own part of the fee the rule gives for the trade's amount: the tier's share to the address the coin was launched with, the rest to the Admin of the moment, the Referrer Fee to the referrer named, nothing to anybody else, and the tax and the Opening Fee to the Tax Vault. Every fee's two Credits summed to it; every Credit is booked to an address a fee named; the claims back them one for one; they are the fees taken less the payments made. |
| `invariant_noKeyOfOursMovesACreditALockOrASeed` | Around every call of the Admin, the round key, the ladder key and the Guard, made or refused, nothing no key may move had moved; a Payout Call paid owners alone; a lock paid its Creator alone, by its schedule. |
| `invariant_conservation`, `invariant_solvency` | The security standards' own: every ledger of ours is backed; every Credit and every claim a posted round could still pay could be paid at once. |
| `invariant_monotonicity` | What only grows never shrank: each coin's Creator Tier, its record of Graduation, its book of Creator Credits, its tax and its Opening Fees, and the number of rounds, read by the handler after every call it makes and held against the reading before. |
| `invariant_accessControl`, `invariant_roundingDirection` | The standards' two probing properties: 22 pairs of a privileged call and a caller that must be refused; a round trip through a pool never returns more than it cost. |

**What the review found, and what the campaign does about each.**

1. **Monotonicity held nothing.**
   The standards' mixin keeps its last observation in the test contract, written inside the invariant function, and Foundry does not keep what an invariant function writes: in a campaign the property compared nothing.
   The mixin is no longer inherited.
   The handler reads the series after every one of its calls and keeps the reading in its own storage, which a campaign does keep (`WholeSetHandler._watch`).
   `test_wholeSet_theSeriesCheckSeesAFall` lowers the Distributor's count of rounds in storage and sees the handler's next call find it.
2. **The remover could not remove.**
   `test/utils/SeedRemover.sol` did not take what a removal returns, so a removal the hook let through ended in the PoolManager's `CurrencyNotSettled`, and the campaign counted any revert as the refusal.
   It takes both currencies now; the fixture reads the refusal by its name and counts any other revert against the first invariant; and a stranger's code tries each range as well.
   `test_wholeSet_theRemoverRemoves_andTheCampaignSeesIt` answers the hook's callback for it and sees the owner's code remove liquidity, the count rise and the invariant fail.
   The unit and fork tests that used the same remover with a bare `vm.expectRevert()` expect the refusal by name too.
3. **No claim was tried that should be refused.**
   Every root was one leaf equal to its total, every call carried one claim, and a paid or cancelled round returned before any call.
   Rounds now name one to three holders, one tree in four of several holders is a false root that owes its whole total to each, and a call carries every claim of a round, the same with its first claim repeated, one holder's claim alone, or one holder's claims on two rounds.
   What each call must do is worked out first from the campaign's own book of each round, and the call is held to it: refused by the right name, or paid to the unit.
4. **A fee's Credits were checked against the hook's own event.**
   The two numbers of `FeeCredited` were compared with each other and with the hook's own view of the share.
   Around every trader's swap the handler now reads, from outside, the Credit of the address it launched the coin with, of the Admin of the moment and of the referrer, the claims the PoolManager holds for the hook and for the Tax Vault, and the trader's balance; works the four fees out a second time from the trade's amount by the rule (`WholeSetFixture.feesByTheRule`, from the settings file, the tax and the second it noted at each launch, and the clock); and holds each owner's Credit to its own part, at the tier the campaign's own raises made, which the hook's is held to after every call.
5. **A prank was spent before its call** in `vaultBurn` and `vaultSupport`, so the Keeper never made those calls.
   Every argument is read before the prank.
6. **The window around a key's call missed calls.**
   It now closes around the Guard's `cancelRoots`, the Admin's `registry.list`, the delisting of an asset coins are paired with, a revoke that leaves its role vacant, and every key's call made while a role is vacant, when the key that was revoked goes on trying; and it closes around a call that was refused as well as one that went through.

A seventh came from the main session's read of the reworked campaign at `0c835e8a`, and is closed on this tree:

7. **No campaign held what a pot has free.**
   With the line of the Guard's cancel that frees what the round had reserved removed, every invariant of this campaign and all nine of the Distributor's own passed: the pots, `reservedOf <= potOf` and solvency were all still true, while a cancelled round's total stayed out of every later root's reach for good, the holders' money in the pot with no way out.
   Only two tests driven by hand saw it.
   `invariant_aRoundNeverPaysMoreThanItsCoinsPot` now holds `availableOf` and `earningsAvailableOf` of every coin's pots to the pot less the unpaid totals of that pot's live rounds, from the handler's own book of each round, and the Distributor's own campaign holds the same figure from the rounds it reads (`invariant_whatAPotHasFreeIsThePotLessItsLiveRounds`), where a refused payment put back is reached as well.
   The same read noted that two of the handler's checks subtracted a reading after from a reading before, so a book that moved the wrong way would underflow, undo the handler's call and hide; they compare first now, as the fee's check did, and so does the reading of what a Destination's coin waits.

**A green run is not an empty one.**
A first version started every run from seven untraded coins, and a run of 64 calls reached Graduation in 10 runs of 130 and a paid round in 2.
Each run now starts from a seeded market: trades in every pool, two pots filled, a round posted from half of each (an honest tree of three holders and a false root of two), and two coins a held hour past their targets.
The handler prefers a pool, a pot or a round it can act on, and one claim call in four names its round exactly, whatever state the round is in.
The two rounds were seeded during the rework: without them a run of 128 calls posted one or two rounds, mostly late, and stopped a false root at its total in 1 run of 33.

Measured on 2026-11-28, with a line written at the end of every run by a hook added in a scratch copy (the tree carries no such write), over 33 runs of 128 calls, the default depth, and 65 runs of 256, CI's:

| What a run reached at least once | Of 33 runs of 128 calls | Of 65 runs of 256 calls |
| --- | ---: | ---: |
| A trade, its Credits read per owner (48 a run, and 76) | 33 | 65 |
| Graduation recorded | 23 | 61 |
| A tier raised | 14 | 42 |
| A round posted beside the seeded two (3.3 rounds a run, and 5.3) | 33 | 65 |
| A round cancelled by the Guard | 14 | 39 |
| A round paid | 31 | 64 |
| Several claims in one call | 26 | 58 |
| A paid claim sent again and passed over | 22 | 58 |
| A claim refused inside the Round Delay | 10 | 23 |
| A claim refused on a cancelled round | 9 | 26 |
| A false root stopped at its total | 19 | 51 |
| A round paid in the coin itself | 0 | 6 |
| A Creator Lock claimed | 23 | 62 |
| A key revoked and its role left vacant (87 key calls made meanwhile, and 548) | 20 | 48 |
| An asset coins are paired with delisted | 7 | 40 |
| A new Listing | 20 | 47 |
| A removal tried by the owner's code, and by a stranger (7 of each a run, and 16) | 33 | 65 |

A round paid in the coin itself is the thin one: none of 33 runs at the default depth, 6 of 65 at CI's.
That path rests on the test that drives the handler by hand and on the fork's `ForkDistributorTax.t.sol`, which pays rounds in the coin from real tax.
`test_wholeSet_theHandlerReachesEverySubject` drives every call and counts each outcome exactly, so no invariant is held by a handler that never reaches its subject: each refused claim there is a call that was made, and the count of each refusal is asserted.

**Each invariant fails when its guard is removed.**
Twenty-five guards were removed in turn on 2026-11-28, each in a scratch copy of the workspace, the worktree's sources never touched: the seven of the first run, the Distributor's three the review named and the hook that refuses pokes and passes real removals, seven more that the rework can now see, three about what a pot has free, and four of the Round Delay's own.
Twenty were run against the whole campaign, both contracts, at the default depth (32 runs of 128 calls), with `--no-dynamic-test-linking` (below).
Every one failed an invariant in the campaign itself, by the name in the table, and not only the test driven by hand.

| What was removed | The invariant that failed in the campaign |
| --- | --- |
| The hook's refusal of every removal (`SeedPositionLocked`) | `invariant_liquidityNeverLeaves`: "a removal went through" |
| The same refusal kept for a zero-liquidity poke alone, every real removal let through | `invariant_liquidityNeverLeaves`: "a removal went through" |
| A raise must name a tier above the one held (`InvalidTier`) | `invariant_aCreatorTierNeverFalls`: "a tier fell, or a raise did not raise"; `invariant_monotonicity`: "what only grows shrank: a coin's Creator Tier" |
| Only the ladder key raises (`NotLadderKey`) | `invariant_aCreatorTierNeverFalls`: "a raise by the wrong caller"; `invariant_accessControl`: "unauthorised caller reached 'raiseTier, by the round key'" |
| A root may not owe more than its own pot holds unreserved (`RootExceedsPot`) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "a root or a claim reached past its own pot" |
| A claim on a cancelled round is refused (`RoundCancelled`, in the claim) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "a claim or a cancel did other than its round's book says" |
| A claim paid already is passed over (`isClaimed`) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "a claim or a cancel did other than its round's book says" |
| A round never pays past its total (`RoundTotalExceeded`) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "a root or a claim reached past its own pot"; `invariant_solvency` |
| A claim inside the Round Delay is refused (`RoundDelay`) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "a root or a claim reached past its own pot"; `invariant_solvency` |
| The Guard's cancel frees what its round had reserved (the line removed: it frees nothing) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "what a Reward Tax pot has free is not the pot less what its live rounds still hold" |
| A claim leaves what its pot has free as it was (made to free what it paid) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: the same message; `invariant_solvency` |
| Only the round key posts a root (`NotRoundKey`) | `invariant_aRoundNeverPaysMoreThanItsCoinsPot`: "a root posted by other than the round key of the moment"; `invariant_accessControl`: "postRoot, by the ladder key" |
| The platform's Credit is the fee less the Creator's (written as its own rounded share instead) | `invariant_theCreditsOfAFeeSumToTheFee` |
| The Creator's share booked to the Admin and the Admin's to the Creator, every sum kept | `invariant_theCreditsOfAFeeSumToTheFee`; `invariant_conservation`: "a Destination holds and is owed what its coins wait" |
| A Referrer Fee booked to the Admin, every sum kept | `invariant_theCreditsOfAFeeSumToTheFee`, and no other |
| The Platform Fee taken at twice its rate, the hook's event and its Credits still agreeing | `invariant_theCreditsOfAFeeSumToTheFee`, and no other |
| Only its Creator claims a Creator Lock (`NotCreator`) | `invariant_noKeyOfOursMovesACreditALockOrASeed`: "a Creator Lock paid other than its Creator"; `invariant_accessControl` |
| Only the Guard cancels a root (`NotGuard`, in `cancelRoot`) | `invariant_noKeyOfOursMovesACreditALockOrASeed`: "a key's call moved what no key may move" |
| Only the Guard cancels a range (`NotGuard`, in `cancelRoots`) | `invariant_noKeyOfOursMovesACreditALockOrASeed`: "a key's call moved what no key may move"; `invariant_accessControl`: "cancelRoots, by the round key" |
| A pool's booked tax is added to by each swap (rewritten instead) | `invariant_monotonicity`: "what only grows shrank: a coin's tax booked"; `invariant_conservation` |

Each also fails `test_wholeSet_theHandlerReachesEverySubject`, at the count the removal changes, with one exception that the run found and that is mended.
With `NotRoundKey` removed that test stayed green: the only other poster it tried was the Guard, whom `GuardCannotPost` refuses on its own.
A stranger's attempt was added to it, and run again it fails with "only the round key posts: 3 != 2".
The other seventeen removals of the first eighteen were run before that one line was added to the test, and before the campaign held what a pot has free: since then the handler gained one view and compares three readings before it subtracts them, and the invariants gained one assertion, so nothing that failed then can pass now.
The campaign as it stands passes on this tree in both contracts.

The two rows about what a pot has free are the main session's finding at `0c835e8a`: with the Guard's cancel freeing nothing, every invariant of this campaign and of the Distributor's own passed.
They were run on this tree, and so were three against the Distributor's own campaign, which now holds the same figure from the rounds it reads and reaches a refused payment as well:

| What was removed, against the Distributor's own campaign | The invariant that failed |
| --- | --- |
| The Guard's cancel frees what its round had reserved | `invariant_whatAPotHasFreeIsThePotLessItsLiveRounds`, and no other of its ten |
| A refused payment put back leaves what its pot has free as it was (made to raise it) | `invariant_whatAPotHasFreeIsThePotLessItsLiveRounds`; `invariant_eachPotIsItsDepositsLessItsPayments`, by an underflow in the Distributor's own view |
| A claim leaves what its pot has free as it was (made to free what it paid) | `invariant_whatAPotHasFreeIsThePotLessItsLiveRounds`; `invariant_eachPotIsItsDepositsLessItsPayments`, by the same underflow |

The last four are the Round Delay's own, run against the unit tests that name them:

| What was removed | The test that failed |
| --- | --- |
| The gate's hold of a live chain to the decided Round Delay | `test_gate_aLiveChainWithAShortRoundDelayIsRefused_whateverItsFileSays`, `test_gate_aLiveChainWithALongerRoundDelayIsRefused` and `test_gate_aTestnetMayCarryAShortRoundDelay_andTheSameFileMarkedLiveMayNot` |
| The gate's hold of the deployed delay to the settings file's | `test_gate_aRoundDelayThatIsNotTheFilesIsRefused` |
| The Distributor's bounds on the delay it is given | `test_delay_aDeploymentOutsideTheBoundsIsRefused` |
| The Distributor keeps the delay it is given (made to keep 24 hours whatever it is given) | `test_delay_isTheDeploymentsSetting_andEachDistributorKeepsItsOwn`, `testFuzz_delay_anyDelayInsideTheBoundsIsKept` and `test_delay_aDeploymentOutsideTheBoundsIsRefused` |

No removal left everything green.
The fifth invariant has no guard of its own to remove for a Credit: no function in the contracts lets a key move one at all, so the property is held by absence.
Its detector is shown live another way: `test_wholeSet_theKeyCheckSeesAMovedCredit` rewrites a Credit in the hook's storage and sees the hash the handler takes around every key's call change.

The first attempt at such a run, on 2026-11-27, proved nothing and is worth knowing about.
Forge 1.8.3 does not recompile a test when only the bytecode of a source it deploys has changed ("dynamic test linking", on by default), and this campaign, which deploys through `script/deployment/`, went on running the first removal's hook: all seven removals reported the first one's failure, to the same unit of gas.
Every run above passes `--no-dynamic-test-linking`.
CI builds from nothing and is not affected; anyone who changes `src` and runs this campaign locally is (`README.md`, gotcha 39).

**What the campaign still does not prove.**
Said here so nobody reads the table above as more than it is.

- **That the fee rule is the right rule.**
  The second copy of the rule in the fixture is the rule of ADR 0026 and 0027 written again by the same lane; it holds the hook to it to the unit, per owner, and says nothing about whether 1.00% of that side at that rounding is what was meant.
- **The Tax Vault's own buys, per owner.**
  A burn's or a holders' buy pays the Platform Fee too.
  Those fees are still held only to the hook's own event: its two Credits sum to the fee, the Creator's at the tier the campaign's own raises made.
  That the fee is the rule's for the buy's amount, and that each Credit reached its owner, is read around traders' swaps alone.
  The tax campaign and the Destinations' campaign hold the vault's books.
- **A holder the asset refuses.**
  The campaign's three holders are plain addresses that every asset pays, so a refused payment, which leaves a claim owed and puts every figure back, never happens here.
  It is held by the Distributor's own campaign and unit tests.
- **A proof that does not verify.**
  Every claim the campaign sends carries a valid proof; `InvalidProof` is the Distributor's own tests'.
- **That a revoke vacates.**
  The campaign reads who holds a role from `StokerKeys` itself, so a revoke that left the holder in place would look like no vacancy at all; `Keys.t.sol` holds that.
- **A call from nobody.**
  While a role is vacant the campaign has the revoked key try, never the zero address: no chain can produce a call from it, and a pranked one passes `msg.sender != holder` for a vacant role in a test alone (`README.md`, gotcha 57).
- **A stranger's removal of somebody else's position.**
  v4 keeps a position by its owner, so a stranger's code can only name a position it does not have; what is held there is that the hook refuses by name before v4 looks, not anything about v4's own ownership.
- **Depth.**
  The eight invariants are checked after every call of 32 runs of 128 calls locally and 64 runs of 256 in CI, and the two probing properties over 32 runs of 128.
  Every removal of the guard-removal run was found at the local depth; some are met in the seeded market itself, before a run's first call.
  A defect that needs a rarer sequence than the table above reaches, a round paid in the coin among them, may not be found by a campaign of this size.

**What it adds to CI.**
The campaign runs fewer and longer runs than the profile's, since Graduation, a raise, a lock's claim and a paid round each come at the end of a sequence: in CI 64 runs of 256 calls for the eight invariants (16,384 calls, every invariant after each), and 32 runs of 128 for the two probing properties, each probe a snapshot rolled back.
The reworked handler does more around every call than the first one did: each owner's Credit, the claims and the trader's balance read on both sides of a trade, and the fees worked out a second time; a hash of everything no key may move on both sides of every key's call, refused or made; 51 values read after every call; and the invariants read every round's own book.
On this Mac on 2026-11-28, under a moderate load, at CI's depth the main contract took 201 seconds and its probes 55, of 1,265 seconds of CPU for the whole local suite, whose wall time, 207 seconds, the campaign now sets; at the default depth 54 seconds and 27, of 473, with a wall time of 63.
Those are of the commit before the campaigns came to hold what a pot has free; with that, and under a heavier load, the same run took 279 seconds and 76 at CI's depth, of 1,838 and 283, and the Distributor's own campaign, whose new property reads every round after every call, 212 where it took 129.
Before the rework the main contract took 168 seconds at CI's depth, under a heavier load; under that heavier load, in a scratch copy, the reworked one took 326, so the rework about doubles it.
In CI's `contracts` job the first campaign's main contract took 103 seconds and its probes 16 (run 46056373135, 2026-11-27); the reworked one's took 174 and 44 (run 46188595615, 2026-11-28, the first with the rework and the commit before the last property), of 882 seconds of CPU for that commit's 592 local tests and 267 of wall time.
That run's job took 26 minutes 29: the build 20 minutes 59, the step that runs every local test 4 minutes 27, the gate 23 seconds.
The job's time follows the runner it lands on, so it was given as ranges over 2026-11-27's runs, before the rework: five of `main` on the same sources took 15 minutes 06 to 19 minutes 47, and this slice's three took 19 minutes 18, 25 minutes 04 and 26 minutes 40.
Of those three, the build, which compiles this slice's scripts and tests, took 15 minutes 51 to 21 minutes 32 (12 minutes 26 to 16 minutes 15 on `main`); the step that runs every local test 2 minutes 16 to 4 minutes 09 (1 minute 42 to 3 minutes 11 on `main`); and the gate itself (Slither's install, the sources built for it, solhint, Slither and the pre-deployment gate) 28 to 37 seconds.
On those averages the slice added about six minutes, and 26 minutes 40 was too near the job's limit of 30, which is 45 since this slice; the rework adds a minute or two to the tests' step, and one run says no more than that about the build.

The build is the part to watch, and not for its time.
With this slice's tests added, one compiler process building the whole workspace held 11 GB, and CI's 16 GB runner died in the build step twice with no compiler error.
CI now builds in parts (`script/build.sh`), each a process that ends; the largest of them held 4.7 GB, measured the same way before the rework (`README.md`, gotcha 48), and it is the part with the invariant campaigns, which the rework made larger.
Its footprint was not measured again; the build step of the first CI run with the rework finished in 20 minutes 59, inside the range of the day before.

## 4. The checks of a deployment

`script/deploy.sh <chain> fork|live` deploys the nine contracts in the one order that works and runs `script/deployment/DeploymentChecks.sol`: 77 checks straight after the deployment on a live chain and 76 on a testnet, three more once the three server keys are held.
The one check a testnet does not make is the Round Delay held to the decided 24 hours: a chain whose settings file does not say `"live": true` may carry a shorter delay, and every run then prints the delay it found and the 86,400 seconds a live chain must carry.
`docs/runbooks/evm-mainnet.md` lists what the checks assert and why.
`test/unit/DeploymentGate.t.sol` makes each mistake a deployment could carry for good, one a test, and reads the name of the check that refuses it: a live chain with a Round Delay of five minutes, whatever its file says, and one of 48 hours; the testnet's own file marked live; a Round Delay that is not the file's; one outside the Distributor's bounds, which never deploys; a Distributor made for another vault, the Admin as a server key, one address in two roles, the deployer as the Admin, a piece of 100, a ladder off the decided shares, a setting that is not the file's, a Destination of another deployment, a hook that is not this build's, other code at a contract's address, a missing contract and the wrong chain.
It also holds the two chain files to each other: the same figure for every setting but the Round Delay, Robinhood Chain's saying it is live with 86,400 and its testnet's saying it is not with 300.
And it reads every file under `script/config`: the gate takes a file's own word for whether its chain is live, so a file that says it is not must be a testnet's that the test names, and a third chain's file marked not live with a short delay fails there until somebody names it on purpose (shown with such a file in a scratch copy).

Proven on forks through the scripts themselves, on 2026-11-28 with the Round Delay a setting:

- A fork of Robinhood Chain (`deploy.sh robinhood fork`): 77 checks made and none failed, in the simulation and again on the fork, the Round Delay held to the decided 24 hours among them.
- The same fork with the file's `roundDelay` set to 300 in a scratch copy: the simulation ends in `FAILED the Round Delay is the decided 24 hours: this chain is live (ADR 0029)`, 77 checks made and 1 failed, and nothing is sent.
- A fork of testnet 46630 (`deploy.sh robinhood-testnet fork`): 76 checks made and none failed, twice, with the note of its 300 seconds.
- The rehearsal on a fork of the testnet (`rehearse.sh robinhood-testnet fork`): 94 transactions and 31,515,631 gas, the deployment's 16,693,516 among them; 79 checks with the keys held; it read the deployment's own delay, 300 seconds, from the Distributor, moved the fork's clock 400, and `pay` paid each holder both rounds in one payment; `report` found the books whole.
  Run with the clock moved 200 seconds, `pay` stops by name ("the Round Delay has not run: this deployment's is 300 seconds, and the rounds pay in 99 more") and sends nothing.
- Robinhood Chain at the pinned block in `test/fork/ForkDeploymentGate.t.sol`.

A fork's forge records now go to a folder of their own (`cache/fork-broadcast/`), and a fork's rehearsal makes throwaway keys unless `REHEARSAL_KEYS` names a directory: before, a fork of 46630 wrote over the live testnet run's latest records and read its real keys.

On the testnet itself, on 2026-11-28, two sets.
The first, the nine contracts deployed from `8e80f16c` with the Round Delay's 24 hours still in their source, passed 76 checks on the chain and 79 with the three server keys held, and its rehearsal ran from `fund` to `rounds`, 92 transactions; its rounds pay a day after they were posted, which is why the delay became a setting, and its `pay` was not waited for.
The second, deployed from `67a97384` with the file's 300 seconds, passed the same 76 and 79, every source verified on the explorer by the one command, and its rehearsal ran whole: 93 transactions from `fund` to `pay`, each read back with a successful receipt, `pay` 5 minutes 38 seconds after the last root was posted, and `report` found the books whole with every pot paid out.
Issue #251 lists the second set's transactions, and the first set's in an earlier comment.
The factory's code, which the checks cannot compare, was read by hand on the first set: its creation transaction's input begins with that build's creation code byte for byte.

## 5. Static analysis

Slither 0.11.3 with the security standards' config reports 90 findings on this tree: 3 of high impact, 20 medium, 33 low, 34 informational.
They are the 90 of the tree before the Round Delay became a setting, six of them moved with the Distributor's source and read again on 2026-11-28: its three comparisons of the time (the claim, the cancel and the range cancel, now against the deployment's own delay, never under a minute) and its three uses of assembly (the payment and the transient guard, unchanged).
The constructor's new bound and the immutable raised nothing.
Each of the 90 was read for this report against the triage in `README.md`, and every one is a class explained there:

- **High (3).** One `transferFrom` from a named address, the funding call's own caller carried through the Tax Vault's own unlock; and two state variables "never initialized" (`_terms`, `_references`), which is Slither not being able to read the two functions that write them.
- **Medium (20).** Thirteen return values not used (a new pool's tick, a fresh position's fee delta, the fields of `getSlot0` a reader does not need, the empty answer of an unlock, `settle`'s amount); three locals "never initialized" and two reentrancy findings on the Payout Call (a Credit is cleared before its payment and added back after a refusal, behind a guard); a division before a multiplication (the support range rounded down to the tick spacing, on purpose); a strict equality (a lock's `paid == 0`, an amount, never a balance).
- **Low (33).** Fifteen comparisons of the time, the only clock these contracts read; fourteen writes or events after a call of the PoolManager's, of a contract of ours or of the listed Quote Asset's; two calls in the Payout Call's loop; two addresses with no zero check, each on purpose.
- **Informational (34).** Eleven uses of assembly, one function of cyclomatic complexity 12, and 22 functions "never used", all of which run in every swap or vault call.

They are kept as the triaged set, `slither.db.json`, and `script/gate.sh` fails CI on any finding outside it, of any severity.
An id there carries the finding's place in the source, so a change to `src` brings its findings back until they are read again.

Until 2026-11-28 that sentence was true of medium and high findings alone, and this report said otherwise.
The standards' config sets `fail_on` to medium, and Slither puts a config's value above `--fail-pedantic` on the command line, so a low or informational finding outside the set was printed and passed.
It was found when the Distributor's source moved: its six findings came back under new ids, and the gate went on to say "no finding beyond the 90 triaged".
The gate now counts what Slither lists outside the set itself and fails on any, by name; with the six moved it failed, with them read and triaged it passes, and with one informational finding taken out of the set it fails again.
It also builds the sources for Slither from nothing on every run: a build of only what changed left a second, partial record beside the last, and Slither read both (CI, which builds from nothing, was not affected).

**What Slither cannot see is the larger part of what matters.**
It cannot build its own representation of thirteen functions under this workspace's compiler pipeline, and says so on every run: the hook's `_beforeSwap`, `_afterSwap`, `_feesOnSpecified`, `_followReference`, `referenceTick` and `registerLaunch`; the factory's `_placeSeed` and `_firstBuy`; the Tax Vault's `addSupport`, `burn`, `buyForHolders`, `_swapIn` and `_addLiquidity`.
So it analyses nothing of the fee taken in a swap, the seed, the First Buy, or the vault's buys and additions, and its "never used" and "never initialized" findings are that blindness seen from the other side.
Those paths rest on the tests and the campaigns alone.

`forge lint src` reports nothing; each finding it ever raised is fixed or annotated in the code with its reason.

solhint 6.2.4 with the standards' rules reports no error and 55 warnings, all of five classes: reading the time (30; the only clock these contracts read, since `block.number` is not one here), inline assembly (18; transient storage, and calls that copy no return data), cyclomatic complexity (3), an empty block (2; the receives that take the native asset from the PoolManager alone) and a function over 60 lines (2).

## What none of this covers

Said once, plainly, so nobody reads a green gate as more than it is.

- **Nobody outside has read the code.**
  Everything above was written and run by the lanes that wrote the contracts and by the main session's reviews.
  A gate finds what its author thought to ask.
- **Business logic the tests do not state.**
  The invariants hold the five properties custody rests on and the ledgers; they do not hold that a fee is the right fee or that the Reference Price's rates are the right rates.
  What a held price can still take, and what holding the buys off costs, is measured in `README.md` and accepted there, not excluded.
- **The Quote Asset's issuer.**
  A Stock Token's issuer can block, pause, burn from the PoolManager and upgrade all of them at once; the first two are tested, the last two are not and cannot be from here (ADR 0028).
- **Uniswap v4 itself, and OpenZeppelin's `BaseHook`**, in a release (v1.2.1) that none of its three review reports covers.
- **The factory's runtime on a live chain**, beyond the explorer's verification of its source.
- **Anything off the chain**: the Reward Engine's rounds, the count of Active Days, the Keeper, the alarms, the site's quotes. None is built or it is another slice's.
- **A live chain.**
  Nothing has been deployed to one.
  The testnet's deployment is a rehearsal of the scripts and the paths, with a test Admin whose key is a file.
