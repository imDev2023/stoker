// A Round Root's tree (#255, ADR 0029), as OpenZeppelin's `MerkleProof` verifies it: each leaf is the Distributor's
// `leafOf` (the chain, the Distributor, the coin, the round, the holder and the amount, ABI-encoded and hashed twice),
// and each step hashes the sorted pair, so a proof is the siblings from the leaf up. A node with no sibling is carried up
// as it is. The leaves are taken in the holders' address order, so the same figures always make the same root.
import { concat, encodeAbiParameters, keccak256, parseAbiParameters, type Address, type Hex } from "viem";

const LEAF = parseAbiParameters("uint256, address, address, uint256, address, uint256");

/** The Distributor's leaf of `holder`'s claim of `amount` on `round` of `coin`. */
export const leafOf = (chainId: number, distributor: Address, round: number, coin: Address, holder: Address, amount: bigint): Hex =>
  keccak256(keccak256(encodeAbiParameters(LEAF, [BigInt(chainId), distributor, coin, BigInt(round), holder, amount])));

const pair = (a: Hex, b: Hex) => (BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a])));

/** The root of `leaves` and each leaf's proof, in the leaves' order. */
export function merkle(leaves: Hex[]): { root: Hex; proofs: Hex[][] } {
  if (leaves.length === 0) throw new Error("a Round Root needs at least one leaf");
  const proofs: Hex[][] = leaves.map(() => []);
  // Which leaves sit under each node of the current level, so each is given its sibling at every level.
  let level = leaves.map((h, i) => ({ h, under: [i] }));
  while (level.length > 1) {
    const next: typeof level = [];
    for (let i = 0; i < level.length; i += 2) {
      const [a, b] = [level[i]!, level[i + 1]];
      if (!b) {
        next.push(a);
        continue;
      }
      for (const k of a.under) proofs[k]!.push(b.h);
      for (const k of b.under) proofs[k]!.push(a.h);
      next.push({ h: pair(a.h, b.h), under: [...a.under, ...b.under] });
    }
    level = next;
  }
  return { root: level[0]!.h, proofs };
}

/** A round's tree from its claims, in address order: the root and each wallet's proof. */
export function roundTree(chainId: number, distributor: Address, round: number, coin: Address, claims: { wallet: string; amount: bigint }[]) {
  const ordered = [...claims].sort((x, y) => (x.wallet.toLowerCase() < y.wallet.toLowerCase() ? -1 : 1));
  const { root, proofs } = merkle(ordered.map((c) => leafOf(chainId, distributor, round, coin, c.wallet as Address, c.amount)));
  return { root, proofOf: new Map(ordered.map((c, i) => [c.wallet.toLowerCase(), proofs[i]!])) };
}
