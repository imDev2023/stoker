// The whole system as a black box for tests: a throwaway Postgres, a fresh local chain with the real Raydium programs,
// the API Worker under `wrangler dev`, and optionally the web app under `next dev`.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import BN from "bn.js";
import postgres from "postgres";
import { runMigrations } from "@launchpad/db/migrate";
import {
  bootstrapPlatform, LOCAL_QUOTE_LOGOS, LOCAL_QUOTE_PRICES_USD, LOCAL_QUOTE_TOKEN_LIST, localnetKeys, startLocalnet, unluckyQuoteMint, type LocalnetState,
} from "@launchpad/localnet";
import { createSolRoutes, type SolRoutes } from "@launchpad/localnet/routes";
import { startTurboStandIn, type TurboStandIn } from "./turbo";
import { startXStandIn } from "./x";
import { ROBINHOOD_CHAIN } from "@launchpad/evm";
import { deployStoker, deploymentOf, forkArgs, serverKeyVars, type EvmStackEnv } from "./evm";

export type { EvmStackEnv } from "./evm";
export { deployStoker, deploymentOf, forkArgs, QUOTE_CANDIDATES, serverKeyVars } from "./evm";
export { startRpcStandIn, type RpcBehaviour, type RpcFault, type RpcRule, type RpcStandIn } from "./rpc";
export { runMigrations } from "@launchpad/db/migrate";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type StackEnv = {
  apiUrl: string;
  webUrl: string | null;
  rpcUrl: string;
  /** The stack's database as its owner, the plain role the API connects as. */
  databaseUrl: string;
  /** The same database as the server's superuser, for a test that needs a role of its own (`row-security.test.ts`). */
  databaseAdminUrl: string;
  webhookSecret: string;
  /** Bearer token for the API's operator endpoints. */
  operatorToken: string;
  /** Stands in for the operator's chat webhook: the API posts alerts here, and a GET lists every one received. */
  alertSinkUrl: string;
  /**
   * Stands in for Helius's webhook API: `GET` and `PUT /v0/webhooks/:id?api-key=` on one webhook, as the API keeps its
   * watched addresses current. The key and id the API was given, so a test can read the webhook back.
   */
  heliusApiUrl: string;
  heliusApiKey: string;
  heliusWebhookId: string;
  /**
   * Stands in for ArDrive Turbo and the Arweave gateway (#44): the API posts signed data items, buys credits with SOL
   * sent to `depositAddress` on the local chain, and every coin's metadata URI resolves at `url/<id>`.
   */
  turbo: { url: string; depositAddress: string };
  /**
   * Stands in for twitterapi.io (#160): the mentions job searches it with `apiKey`; `POST /stand-in/posts` puts posts
   * there, `POST /stand-in/rate-limit` makes searches answer 429, `GET /stand-in/requests` lists the searches made.
   */
  x: { url: string; apiKey: string };
  /** What one top-up sends Turbo, in lamports, as the API has it. */
  arweaveTopUpLamports: string;
  /** How long a sold-out curve waits for migration before the API alerts. */
  graduationAlertAfterSeconds: number;
  /** How long after a Graduation the graduation watch keeps backfilling the new pool's trades. */
  poolBackfillSeconds: number;
  /** Where the Fee Collector sweeps revenue: a fresh address per stack, standing in for the cold treasury. */
  treasury: string;
  /** The Fee Collector's settings, as the API has them. */
  sweepThresholdLamports: string;
  sweepFloatLamports: string;
  collectMinLamports: string;
  /** What a Creator must be owed, in lamports' worth, before the Creator Forward pays it. */
  creatorForwardMinLamports: string;
  /** The Graduation Fee (ADR 0015), in lamports, withheld from a Creator's share once their coin graduates. */
  graduationFeeLamports: string;
  /** What a referred trade pays its referrer, in basis points, as the API has it. */
  referralShareBps: number;
  /** How long before it applies a fee change must be announced; short, so a test can wait it out. */
  feeChangeLeadSeconds: number;
  /** The Creator Ladder's Active Day in seconds (ADR 0020): a UTC day unless the stack was started with a shorter one. */
  activeDaySeconds: number;
  /** The Holding Weight's Holding Day in seconds (ADR 0022): a UTC day unless the stack was started with a shorter one. */
  holdingDaySeconds: number;
  /** The Rebate Week in seconds (ADR 0021): a UTC week unless the stack was started with a shorter one. */
  rebateWeekSeconds: number;
  /** What a wallet's waiting Volume Rebates must reach before they are paid, in lamports, as the API has it. */
  rebateMinLamports: string;
  platform: LocalnetState;
  /** The unlucky Quote Asset's mint (`unluckyQuote` in the options, #282), searched for once when the stack starts; null without it. */
  unluckyQuote: string | null;
  /** The Raydium CPMM pools of SOL the API routes buys paid with SOL through, standing in for Jupiter. */
  solRoutes: SolRoutes;
  /** The API key the web server names itself with, so its server-side requests are not counted as one anonymous IP; null without the web app. */
  webApiKey: string | null;
  /** Every variable the API was started with, so a test can start a second API that differs in one setting. */
  apiVars: Record<string, string>;
  /**
   * The EVM side (#252): a fork of Robinhood Chain with our contracts deployed, which the API indexes; null when the
   * stack was started without `ROBINHOOD_RPC_URL` (an archive endpoint) or with `STACK_EVM=off`, and the EVM tests skip.
   */
  evm: EvmStackEnv | null;
};

export type StackOptions = {
  /** Taken automatically from the free ports unless set, so parallel suites never share a chain. */
  rpcPort?: number;
  /** Small, so tests can graduate a Launch cheaply; production uses 85 SOL. */
  graduationTargetSol?: number;
  /** Short, so a test can see a stuck Launch alerted without waiting minutes; production uses 300. */
  graduationAlertAfterSeconds?: number;
  /**
   * Bundle Radar's Snipe Window in slots after a launch's own; production uses 5 (about two seconds). The backend suite
   * keeps it short enough to see a buy fall outside it; the UI suite makes it long enough to hold every seeded trade.
   */
  snipeWindowSlots?: number;
  /**
   * The Creator Ladder's Active Day in seconds (ADR 0020); a UTC day unless set, as in production, so no coin of a run
   * ever counts a second day. The backend suite shortens it to see a coin climb.
   */
  activeDaySeconds?: number;
  /**
   * The Holding Weight's Holding Day in seconds (ADR 0022); a UTC day unless set, as in production, so a coin of a run
   * is checked once and no Holding Lot ever reaches a step. The backend suite shortens it to see coins age.
   */
  holdingDaySeconds?: number;
  /**
   * The Rebate Week in seconds (ADR 0021); a UTC week unless set, as in production, so no week of a run ever ends. The
   * backend suite shortens it to see a week settled and paid.
   */
  rebateWeekSeconds?: number;
  /**
   * Adds the unlucky Quote Asset to the chain, priced at 1 USD (#282): its account for the operations wallet has an
   * address that takes many tries to derive (`unluckyQuoteMint` in tools/localnet), so its Platform Fee claim costs
   * the most compute units an address can make one cost. The backend suite asks for it; the UI suite's pages, which
   * list every Quote Asset, stay as they are.
   */
  unluckyQuote?: boolean;
  /** Settings of the EVM deployment beside its addresses (#302), such as the Keeper's limit of Tax Vault coins a run. */
  evmDeployment?: { maxVaultCoins?: number };
  web?: boolean;
};

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs: number, log?: () => string) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) return;
    } catch {
      // not ready yet
    }
    if (Date.now() > deadline) throw new Error(`${what} did not become ready within ${timeoutMs / 1000} s\n${log?.() ?? ""}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Whether something answers on a local port: how a build folder left by a run that was killed is told from a live run's. */
function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * The role every stack's database belongs to and its API connects as: a plain one, as on the hosted databases, where
 * the API is the tables' owner and nothing more. A superuser passes Row-Level Security whatever the tables say, so a
 * suite run as one would prove nothing about it (#201).
 */
const DATABASE_OWNER = { name: "launchpad_stack", password: "stack" };

/** A fresh database owned by `DATABASE_OWNER` on a server whose user is a superuser; returns the owner's URL and the superuser's. */
async function createOwnedDatabase(serverUrl: string, name: string) {
  const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
  try {
    // A role belongs to the server and stacks start side by side on one, so the role another stack made first is this one.
    await admin.unsafe(
      `do $$ begin
         create role ${DATABASE_OWNER.name} login password '${DATABASE_OWNER.password}' nosuperuser nobypassrls nocreatedb nocreaterole;
       exception when duplicate_object or unique_violation then null;
       end $$`,
    );
    await admin.unsafe(`create database "${name}" owner ${DATABASE_OWNER.name}`);
  } finally {
    await admin.end();
  }
  const adminUrl = new URL(serverUrl);
  adminUrl.pathname = `/${name}`;
  const url = new URL(adminUrl);
  url.username = DATABASE_OWNER.name;
  url.password = DATABASE_OWNER.password;
  return { url: url.toString(), adminUrl: adminUrl.toString() };
}

/**
 * A throwaway database: with `STACK_DATABASE_URL` (a Postgres server whose user is a superuser, for machines without
 * docker), a fresh database on that server; otherwise a Postgres container. `url` is the database's owner, which the
 * migrations and the API use; `adminUrl` is the server's superuser on the same database.
 */
async function startPostgres(): Promise<{ url: string; adminUrl: string; stop: () => Promise<void> }> {
  const server = process.env.STACK_DATABASE_URL;
  if (server) {
    const admin = postgres(server, { max: 1, onnotice: () => {} });
    // A run that was killed never reached `stop`: drop what such runs left behind, told apart by the pid in the name.
    for (const { datname } of await admin<{ datname: string }[]>`select datname from pg_database where datname like 'launchpad_test_%'`) {
      const pid = Number(datname.split("_")[2]);
      if (pid && !alive(pid)) await admin.unsafe(`drop database if exists "${datname}" with (force)`).catch(() => undefined);
    }
    await admin.end();
    const name = `launchpad_test_${process.pid}_${Date.now()}`;
    return {
      ...(await createOwnedDatabase(server, name)),
      stop: async () => {
        const drop = postgres(server, { max: 1, onnotice: () => {} });
        await drop.unsafe(`drop database if exists "${name}" with (force)`).catch(() => undefined);
        await drop.end();
      },
    };
  }
  // A run that was killed never reached `stop`: remove what such runs left behind, told apart by the pid in the name.
  const stale = execFileSync("docker", ["ps", "-a", "--filter", "name=^launchpad-test-pg-", "--format", "{{.Names}}"]).toString().split("\n").filter(Boolean);
  for (const old of stale) {
    const pid = Number(old.split("-")[3]);
    if (pid && !alive(pid)) execFileSync("docker", ["rm", "-f", old], { stdio: "ignore" });
  }
  const name = `launchpad-test-pg-${process.pid}-${Date.now()}`;
  execFileSync("docker", [
    "run", "-d", "--rm", "--name", name, "-e", "POSTGRES_USER=test", "-e", "POSTGRES_PASSWORD=test", "-e", "POSTGRES_DB=test",
    "-p", "127.0.0.1::5432", "postgres:17-alpine",
  ]);
  const stop = async () => void execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  try {
    const port = execFileSync("docker", ["port", name, "5432/tcp"]).toString().trim().split(":").pop();
    await waitFor("postgres", async () => {
      execFileSync("docker", ["exec", name, "pg_isready", "-U", "test", "-h", "127.0.0.1"], { stdio: "ignore" });
      return true;
    }, 60_000);
    return { ...(await createOwnedDatabase(`postgres://test:test@127.0.0.1:${port}/test`, "launchpad")), stop };
  } catch (e) {
    await stop().catch(() => undefined);
    throw e;
  }
}

/** Whether a process with this pid is running on this machine (one we may not signal counts as running). */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Runs a stack process, keeping its output; with `STACK_LOG_DIR` set, the output also streams to `<dir>/<name>.log`.
 * `secret` (an RPC URL that carries a key) is taken out of everything kept, so it never reaches a log or a failure.
 */
function run(name: string, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, secret?: string) {
  const proc: ChildProcess = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  const dir = process.env.STACK_LOG_DIR;
  const file = dir ? (mkdirSync(dir, { recursive: true }), join(dir, `${name}.log`)) : null;
  const keep = (d: Buffer) => {
    const text = secret ? d.toString().replaceAll(secret, "<redacted RPC URL>") : d.toString();
    log += text;
    if (file) appendFileSync(file, text);
  };
  proc.stdout?.on("data", keep);
  proc.stderr?.on("data", keep);
  const stop = () =>
    new Promise<void>((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once("exit", () => resolve());
      proc.kill("SIGTERM");
    });
  return { proc, stop, log: () => log };
}

export const WEBHOOK_SECRET = "test-webhook-secret";

/** The API's Cron Triggers (apps/api/wrangler.jsonc), for running one job through `/__scheduled?cron=`. */
export const QUOTE_REGISTRY_CRON = "*/5 * * * *";
export const GRADUATION_WATCH_CRON = "* * * * *";
export const FEE_COLLECTOR_CRON = "15 * * * *";
export const REWARD_ROUNDS_CRON = "*/10 * * * *";
export const BURN_CRON = "45 * * * *";
export const OPERATOR_TOKEN = "test-operator-token";
/** The stack's minimum payout of Volume Rebates (ADR 0021): 0.001 SOL, just above what an empty wallet must hold. */
const REBATE_MIN_LAMPORTS = "1000000";

/** A stand-in for the operator's chat webhook: keeps every JSON body posted to it and lists them on GET. */
async function startAlertSink() {
  const received: unknown[] = [];
  const server = createHttpServer((req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(received));
      return;
    }
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      try {
        received.push(JSON.parse(body));
        res.writeHead(204).end();
      } catch {
        res.writeHead(400).end();
      }
    });
  });
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

export const HELIUS_API_KEY = "test-helius-key";
export const HELIUS_WEBHOOK_ID = "test-helius-webhook";

/**
 * A stand-in for Helius's webhook API, holding one raw webhook as Helius would have it after the owner created it
 * (runbook, section 7): `GET /v0/webhooks/:id` reads it, `PUT` replaces it, both behind `?api-key=`. Only the fields
 * Helius keeps are stored, so a PUT that drops one shows up as a lost field.
 */
async function startHeliusStandIn(webhookUrl: string, authHeader: string, addresses: string[]) {
  let webhook = {
    webhookID: HELIUS_WEBHOOK_ID, wallet: "stand-in", webhookURL: webhookUrl, transactionTypes: ["ANY"], accountAddresses: addresses,
    webhookType: "raw", authHeader,
  };
  const server = createHttpServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://stand-in");
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.searchParams.get("api-key") !== HELIUS_API_KEY) return json(401, { error: "invalid api key" });
    if (url.pathname !== `/v0/webhooks/${HELIUS_WEBHOOK_ID}`) return json(404, { error: "webhook not found" });
    if (req.method === "GET") return json(200, webhook);
    if (req.method !== "PUT") return json(405, { error: "method not allowed" });
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      try {
        const next = JSON.parse(body) as Partial<typeof webhook>;
        webhook = {
          ...webhook, webhookURL: next.webhookURL ?? "", transactionTypes: next.transactionTypes ?? [], accountAddresses: next.accountAddresses ?? [],
          webhookType: next.webhookType ?? "", authHeader: next.authHeader ?? "",
        };
        json(200, webhook);
      } catch {
        json(400, { error: "invalid body" });
      }
    });
  });
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/**
 * Runs the API Worker under `wrangler dev` with the given vars. Resolves once it answers HTTP at all, so a test can
 * also start a deliberately misconfigured API and look at how it fails.
 */
export async function startApi(opts: { port: number; vars: Record<string, string>; databaseUrl: string }) {
  const { port, vars, databaseUrl } = opts;
  const url = `http://127.0.0.1:${port}`;
  const api = run(
    `api-${port}`,
    "pnpm",
    [
      "exec", "wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--inspector-port", String(await freePort()),
      "--persist-to", mkdtempSync(join(tmpdir(), "launchpad-api-")),
      // Exposes /__scheduled, so tests run the Cron Trigger jobs on demand.
      "--test-scheduled",
      ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]),
    ],
    join(REPO, "apps", "api"),
    { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl, WRANGLER_SEND_METRICS: "false" },
  );
  try {
    await waitFor("API", async () => Boolean(await fetch(`${url}/health`)), 90_000, api.log);
  } catch (e) {
    await api.stop();
    throw e;
  }
  return { url, stop: api.stop, log: api.log };
}

/**
 * A fork of Robinhood Chain under anvil on a free port, with our contracts deployed (./evm.ts). The fork's own URL is a
 * local one with no key, which is all the API and the tests are given.
 */
async function startEvmFork(forkUrl: string, cleanups: (() => Promise<void> | void)[]) {
  const port = await freePort();
  const anvil = run(`anvil-${port}`, "anvil", forkArgs(forkUrl, port), REPO, {}, forkUrl);
  cleanups.push(anvil.stop);
  const rpcUrl = `http://127.0.0.1:${port}`;
  const chainId = async () => {
    const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
    return res.ok;
  };
  await waitFor("EVM fork", chainId, 120_000, anvil.log);
  try {
    return await deployStoker(rpcUrl);
  } catch (e) {
    // The cause is the error with the fork's URL taken out, never the error itself, which could carry the key.
    const reason = new Error(String((e as Error).message).replaceAll(forkUrl, "<redacted RPC URL>"));
    // eslint-disable-next-line preserve-caught-error -- the caught error could carry the RPC key, so its cleaned copy is the cause
    throw new Error(`deploying our contracts to the fork failed: ${reason.message}\n${anvil.log()}`, { cause: reason });
  }
}

/** Starts everything and returns the addresses plus a teardown that stops it all, in reverse order. */
export async function startStack(opts: StackOptions = {}): Promise<{ env: StackEnv; stop: () => Promise<void> }> {
  const cleanups: (() => Promise<void> | void)[] = [];
  // Every cleanup runs even when one fails, so a chain that will not stop never leaves the database container behind.
  const stop = async () => {
    const failures: unknown[] = [];
    for (const c of [...cleanups].reverse()) {
      try {
        await c();
      } catch (e) {
        failures.push(e);
      }
    }
    if (failures.length) throw new AggregateError(failures, "stopping the stack failed");
  };
  try {
    const pg = await startPostgres();
    cleanups.push(pg.stop);
    await runMigrations(pg.url);

    const unluckyQuote = opts.unluckyQuote ? unluckyQuoteMint(localnetKeys().operations.publicKey).toBase58() : null;
    const chain = await startLocalnet({ ...(opts.rpcPort === undefined ? {} : { rpcPort: opts.rpcPort }), unluckyQuote: unluckyQuote !== null });
    cleanups.push(() => chain.stop());
    const platform = await bootstrapPlatform(
      chain.connection,
      chain.rpcUrl,
      new BN((opts.graduationTargetSol ?? 1) * LAMPORTS_PER_SOL),
    );
    // The route pools' lookup table takes a while to become usable, so the API starts meanwhile.
    const { ready: solRoutesReady, ...solRoutes } = await createSolRoutes(chain.connection);

    const sink = await startAlertSink();
    cleanups.push(sink.stop);
    const turbo: TurboStandIn = await startTurboStandIn({ rpcUrl: chain.rpcUrl, port: await freePort() });
    cleanups.push(turbo.stop);
    const x = await startXStandIn(await freePort());
    cleanups.push(x.stop);
    // Small, so a test's top-up is cheap, and still enough for many of the largest images.
    const arweaveTopUpLamports = String(LAMPORTS_PER_SOL / 50);
    const graduationAlertAfterSeconds = opts.graduationAlertAfterSeconds ?? 5;
    // Short, so a test can see the pool backfill close without waiting minutes; production uses 900.
    const poolBackfillSeconds = 8;
    const referralShareBps = 50;
    const feeChangeLeadSeconds = 3;

    // The EVM side (#252), when the stack has an archive endpoint for Robinhood Chain to fork.
    const evm = process.env.ROBINHOOD_RPC_URL && process.env.STACK_EVM !== "off" ? await startEvmFork(process.env.ROBINHOOD_RPC_URL, cleanups) : null;

    const webPort = opts.web ? await freePort() : null;
    const webUrl = webPort ? `http://127.0.0.1:${webPort}` : null;
    const apiPort = await freePort();
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    // As the owner would create the webhook: on the PlatformConfig, nothing else yet.
    const helius = await startHeliusStandIn(`${apiUrl}/v1/webhooks/helius`, WEBHOOK_SECRET, [platform.platformConfig]);
    cleanups.push(helius.stop);
    const fees = {
      treasury: Keypair.generate().publicKey.toBase58(),
      sweepThresholdLamports: String(5 * LAMPORTS_PER_SOL),
      sweepFloatLamports: String(2 * LAMPORTS_PER_SOL),
      collectMinLamports: "100000",
      creatorForwardMinLamports: "100000",
      // Small (0.001 SOL; production charges 0.015), so a test's graduated coin still forwards most of its Creator's share.
      graduationFeeLamports: "1000000",
    };
    const vars = {
      RPC_URL: chain.rpcUrl,
      PUBLIC_API_URL: apiUrl,
      WEB_ORIGIN: webUrl ?? "http://127.0.0.1",
      PLATFORM_CONFIG: platform.platformConfig,
      PLATFORM_ADMIN: platform.admin,
      PLATFORM_LOOKUP_TABLE: platform.lookupTable,
      GRADUATION_TARGET_LAMPORTS: platform.graduationTargetLamports,
      PRICE_SOURCE: "static",
      // ETH's twin on Solana prices Robinhood Chain's native asset (#254): $3,000, so an ETH is worth 20 SOL here.
      QUOTE_PRICES_USD: JSON.stringify({ ...LOCAL_QUOTE_PRICES_USD, ...(unluckyQuote ? { [unluckyQuote]: "1" } : {}), [ROBINHOOD_CHAIN.native.priceTwin!]: "3000" }),
      QUOTE_TOKEN_LIST: JSON.stringify(LOCAL_QUOTE_TOKEN_LIST),
      QUOTE_LOGOS: JSON.stringify(LOCAL_QUOTE_LOGOS),
      OPERATIONS_KEY: JSON.stringify(Array.from(localnetKeys().operations.secretKey)),
      GRADUATION_ALERT_AFTER_SECONDS: String(graduationAlertAfterSeconds),
      POOL_BACKFILL_SECONDS: String(poolBackfillSeconds),
      HELIUS_WEBHOOK_SECRET: WEBHOOK_SECRET,
      HELIUS_API_URL: helius.url,
      HELIUS_API_KEY,
      HELIUS_WEBHOOK_ID,
      OPERATOR_TOKEN,
      ALERT_WEBHOOK_URL: sink.url,
      TURBO_UPLOAD_URL: turbo.url,
      TURBO_PAYMENT_URL: turbo.url,
      ARWEAVE_GATEWAY_URL: turbo.url,
      ARWEAVE_TOP_UP_LAMPORTS: arweaveTopUpLamports,
      // The mentions job (#160) searches the stand-in, never twitterapi.io: no test ever makes a paid call.
      TWITTERAPI_API_URL: x.url,
      TWITTERAPI_API_KEY: x.apiKey,
      // Every coin a test trades is searched in one run, however many others traded lately.
      MENTIONS_COINS_MAX: "100",
      MINT_KEY_SECRET: randomBytes(32).toString("hex"),
      TREASURY_WALLET: fees.treasury,
      SWEEP_THRESHOLD_LAMPORTS: fees.sweepThresholdLamports,
      SWEEP_FLOAT_LAMPORTS: fees.sweepFloatLamports,
      COLLECT_MIN_LAMPORTS: fees.collectMinLamports,
      // Small, so the Creator Forward pays on the little a test trades; a test that wants to see a share wait trades less.
      CREATOR_FORWARD_MIN_LAMPORTS: fees.creatorForwardMinLamports,
      // Small, so a graduated test coin's liquidity rule (ADR 0011) adds on the little its pool trades.
      LIQUIDITY_ADD_MIN_LAMPORTS: "100000",
      GRADUATION_FEE_LAMPORTS: fees.graduationFeeLamports,
      // Short, so a test can announce a rules change and see it refused inside the lead time, then accepted outside it.
      REWARD_RULES_LEAD_SECONDS: "60",
      // Short, so a test can see a copy refused inside a launch's Copy Protection and only labelled after it.
      COPY_PROTECTION_SECONDS: "45",
      // A test visits from any country by naming it in this header; Cloudflare's reading is what production uses.
      COUNTRY_HEADER: "x-test-country",
      SNIPE_WINDOW_SLOTS: String(opts.snipeWindowSlots ?? 40),
      ...(opts.activeDaySeconds ? { ACTIVE_DAY_SECONDS: String(opts.activeDaySeconds) } : {}),
      ...(opts.holdingDaySeconds ? { HOLDING_DAY_SECONDS: String(opts.holdingDaySeconds) } : {}),
      ...(opts.rebateWeekSeconds ? { REBATE_WEEK_SECONDS: String(opts.rebateWeekSeconds) } : {}),
      // Small, so a test trader's Volume Rebates reach a payment on a curve's worth of trading; never under an empty wallet's rent.
      REBATE_MIN_LAMPORTS,
      // Three top Launches, so a test can see one picked and one left out.
      FLYWHEEL_TOP_N: "3",
      // Tiny, so the Flywheel buys on the little revenue a test run makes.
      BURN_MIN_SPEND_LAMPORTS: "100000",
      REFERRAL_SHARE_BPS: String(referralShareBps),
      FEE_CHANGE_LEAD_SECONDS: String(feeChangeLeadSeconds),
      // Every test calls from one address, so the per-IP limits are far out of reach; a test that wants to meet them
      // starts a second API with `startApi` and its own limits.
      ANON_RATE_LIMIT_PER_MINUTE: "1000000",
      ANON_PREPARE_RATE_LIMIT_PER_MINUTE: "1000000",
      SOL_ROUTE_SOURCE: "raydium-cpmm",
      SOL_ROUTE_POOLS: JSON.stringify(solRoutes.pools),
      ...(evm ? { EVM_DEPLOYMENTS: JSON.stringify(deploymentOf(evm, opts.evmDeployment)), ROBINHOOD_RPC_URL: evm.rpcUrl, ...serverKeyVars(evm) } : {}),
    };
    const api = await startApi({ port: apiPort, vars, databaseUrl: pg.url });
    cleanups.push(api.stop);
    await waitFor("API", async () => (await fetch(`${apiUrl}/health`)).ok, 30_000, api.log);
    // As a deploy would: fill the Quote Registry and write the curve rules before anything launches.
    const refresh = await fetch(`${apiUrl}/__scheduled?cron=${encodeURIComponent(QUOTE_REGISTRY_CRON)}`);
    if (!refresh.ok) throw new Error(`first Quote Registry refresh failed: ${refresh.status}\n${api.log()}`);

    let webApiKey: string | null = null;
    if (webPort && webUrl) {
      // As the runbook has the operator do: the web server gets a key of its own.
      const issued = await fetch(`${apiUrl}/v1/operator/api-keys`, {
        method: "POST",
        headers: { authorization: `Bearer ${OPERATOR_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Web server", rateLimitPerMinute: 6000 }),
      });
      if (!issued.ok) throw new Error(`issuing the web server's API key failed: ${issued.status}\n${api.log()}`);
      webApiKey = ((await issued.json()) as { key: string }).key;
      // The coin pages' chart is TradingView's library (#126, ADR 0017), fetched into the web's public folder and never
      // committed: a stack with the web has it, or says at once why not (a token that can read the private repository).
      try {
        execFileSync(process.execPath, [join(REPO, "apps", "web", "scripts", "charting-library.mjs")], { stdio: ["ignore", "inherit", "pipe"] });
      } catch (e) {
        throw new Error(`the web needs TradingView's charting library: ${String((e as { stderr?: Buffer }).stderr ?? e).trim()}`, { cause: e });
      }
      // A run that was killed never reached `stop`: remove the build folders such runs left behind (85 of them, 970 MB,
      // had gathered by 2026-10-28), told from a live run's by whether anything answers on the port in the name.
      const webDir = join(REPO, "apps", "web");
      for (const dir of readdirSync(webDir).filter((d) => d.startsWith(".next-test-"))) {
        const port = Number(dir.slice(".next-test-".length));
        if (port && !(await listening(port))) rmSync(join(webDir, dir), { recursive: true, force: true });
      }
      const web = run(
        `web-${webPort}`,
        "pnpm",
        ["exec", "next", "dev", "--port", String(webPort), "--hostname", "127.0.0.1"],
        join(REPO, "apps", "web"),
        // A separate build directory, so tests never fight a developer's running `next dev` for its lock.
        // The fork's chain is a preview chain of the test site (#253): shown only to a browser with the preview cookie, so every
        // page a test opens without it is Solana's alone, as the site is deployed today.
        { NEXT_PUBLIC_API_URL: apiUrl, API_KEY: webApiKey, NEXT_DIST_DIR: `.next-test-${webPort}`, NEXT_TELEMETRY_DISABLED: "1", ...(evm ? { NEXT_PUBLIC_PREVIEW_CHAINS: evm.chain } : {}) },
      );
      // `next dev` may still be writing as it stops, so the removal tries again for a moment.
      cleanups.push(web.stop, () => rmSync(join(REPO, "apps", "web", `.next-test-${webPort}`), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
      await waitFor("web", async () => (await fetch(webUrl)).ok, 180_000, web.log);
    }

    await solRoutesReady;
    return {
      env: {
        apiUrl, webUrl, rpcUrl: chain.rpcUrl, databaseUrl: pg.url, databaseAdminUrl: pg.adminUrl, webhookSecret: WEBHOOK_SECRET, operatorToken: OPERATOR_TOKEN,
        alertSinkUrl: sink.url, heliusApiUrl: helius.url, heliusApiKey: HELIUS_API_KEY, heliusWebhookId: HELIUS_WEBHOOK_ID,
        turbo: { url: turbo.url, depositAddress: turbo.depositAddress }, x: { url: x.url, apiKey: x.apiKey }, arweaveTopUpLamports,
        graduationAlertAfterSeconds, poolBackfillSeconds, ...fees, referralShareBps, feeChangeLeadSeconds, activeDaySeconds: opts.activeDaySeconds ?? 86_400,
        holdingDaySeconds: opts.holdingDaySeconds ?? 86_400,
        rebateWeekSeconds: opts.rebateWeekSeconds ?? 7 * 86_400, rebateMinLamports: REBATE_MIN_LAMPORTS, platform, unluckyQuote, solRoutes, webApiKey, apiVars: vars,
        evm,
      },
      stop,
    };
  } catch (e) {
    // The reason the start failed is what the caller needs: a cleanup that also fails is logged, never thrown over it.
    await stop().catch((cleanup: unknown) => console.error("stopping the stack after a failed start also failed:", cleanup));
    throw e;
  }
}
