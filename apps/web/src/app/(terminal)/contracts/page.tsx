import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { EvmChainContracts, EvmContract } from "@launchpad/contract";
import { API_URL, listEvmContracts } from "@/lib/api";
import { evmChainsOf } from "@/lib/chains";
import { pageMeta } from "@/lib/meta";
import { visitorChains } from "@/lib/visitorChains";
import { Address } from "@/components/Address";
import { CopyButton } from "@/components/CopyButton";
import { UnauditedStatement } from "@/components/UnauditedStatement";
import cards from "@/components/EvmCoinCards.module.css";
import styles from "../fees/page.module.css";

export const metadata: Metadata = pageMeta({
  path: "/contracts",
  title: "Contracts",
  description: "Every contract Stoker runs on its EVM chains, with its address, its verified source and its ABI, and Uniswap's contracts beside them.",
});

/** The contracts deployed once per coin, whose ABIs the API serves by name (#256). */
const PER_COIN: { name: string; role: string }[] = [
  { name: "StokerCoin", role: "Every coin launched here: a plain coin with no owner. Each has its own address, on its page." },
  { name: "StokerCreatorLock", role: "A coin's Creator Lock, where it has one: holds the Creator's coins and releases them on schedule. Its address is on the coin's page." },
];

/**
 * The contracts page (#256, story 44): for each EVM chain the visitor is shown, every contract of ours with what it does,
 * its address and a link to its verified source on the chain's explorer, and its ABI as JSON from our API; the per-coin
 * contracts' ABIs; Uniswap's contracts ours stand on; and the unaudited statement (ADR 0030). A site that shows no EVM
 * chain has no such page.
 */
export default async function ContractsPage() {
  const evm = evmChainsOf(await visitorChains());
  if (evm.length === 0) notFound();
  const { chains } = await listEvmContracts(evm);
  const shown = chains.filter((c) => evm.includes(c.chain));

  return (
    <div className={`shell ${styles.page}`}>
      <h1 className={`t-h1 ${styles.title}`}>Contracts</h1>
      <p className={styles.lead}>
        On an EVM chain each coin, its pool and its fees live in these contracts, and anyone can read them.
        Every address opens its verified source on the chain&apos;s explorer, and every ABI is served as JSON. Where the fees stand is on the{" "}
        <Link href="/fees">Fees page</Link>.
      </p>
      {shown.length === 0 && <p className={styles.words}>The contracts can&apos;t be read just now. Reload the page in a moment.</p>}
      {shown.map((chain) => (
        <ChainContracts key={chain.chain} chain={chain} />
      ))}
    </div>
  );
}

function ChainContracts({ chain }: { chain: EvmChainContracts }) {
  const titleId = `contracts-${chain.chain}-title`;
  return (
    <section className={`card ${styles.card}`} aria-labelledby={titleId} data-chain={chain.chain}>
      <h2 id={titleId} className={`t-h3 ${styles.cardTitle}`}>{chain.name}</h2>
      <ContractList label={`Stoker's contracts on ${chain.name}`} contracts={chain.contracts} />
      <h3 className={`t-h3 ${styles.cardTitle}`}>One for every coin</h3>
      <ul className={cards.list} aria-label={`Stoker's per-coin contracts on ${chain.name}`}>
        {PER_COIN.map((c) => (
          <li key={c.name}>
            <span className={cards.name}>{c.name}</span>
            <span className={cards.role}>{c.role}</span>
            <span className={cards.where}>
              <a href={`${API_URL}/v1/chains/${chain.chain}/contracts/${c.name}/abi`} target="_blank" rel="noreferrer">ABI (JSON)</a>
            </span>
          </li>
        ))}
      </ul>
      <h3 className={`t-h3 ${styles.cardTitle}`}>Uniswap&apos;s, which ours stand on</h3>
      <ContractList label={`Uniswap's contracts on ${chain.name}`} contracts={chain.uniswap} />
      <UnauditedStatement chain={chain.name} source={chain.source} />
    </section>
  );
}

function ContractList({ label, contracts }: { label: string; contracts: EvmContract[] }) {
  return (
    <ul className={cards.list} aria-label={label}>
      {contracts.map((c) => (
        <li key={`${c.name}-${c.address}`}>
          <span className={cards.name}>{c.name}</span>
          <span className={cards.role}>{c.role}</span>
          <span className={cards.where}>
            <Address value={c.address} />
            <CopyButton value={c.address} label={`Copy ${c.name}'s address`} />
            <a href={c.source} target="_blank" rel="noreferrer">Verified source</a>
            {c.abi && <a href={`${API_URL}${c.abi}`} target="_blank" rel="noreferrer">ABI (JSON)</a>}
          </span>
        </li>
      ))}
    </ul>
  );
}
