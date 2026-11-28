CREATE TABLE "evm_posted_roots" (
	"chain" text NOT NULL,
	"distributor" text NOT NULL,
	"round" integer NOT NULL,
	"coin" text NOT NULL,
	"source" text DEFAULT 'tax' NOT NULL,
	"asset" text NOT NULL,
	"root" text NOT NULL,
	"total" numeric(78, 0) NOT NULL,
	"transaction" text NOT NULL,
	"block" bigint NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"payable_at" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"verdict" text,
	"reason" text,
	"checked_at" timestamp with time zone,
	CONSTRAINT "evm_posted_roots_chain_distributor_round_pk" PRIMARY KEY("chain","distributor","round")
);
--> statement-breakpoint
ALTER TABLE "evm_posted_roots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "evm_round_claims" (
	"chain" text NOT NULL,
	"round_id" text NOT NULL,
	"wallet" text NOT NULL,
	"holding" numeric(78, 0) NOT NULL,
	"weighted_holding" numeric(78, 0) NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	"status" text DEFAULT 'owed' NOT NULL,
	"refusals" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"paid_hash" text,
	"paid_at" timestamp with time zone,
	CONSTRAINT "evm_round_claims_round_id_wallet_pk" PRIMARY KEY("round_id","wallet")
);
--> statement-breakpoint
ALTER TABLE "evm_round_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "evm_rounds" (
	"chain" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"distributor" text NOT NULL,
	"mint" text NOT NULL,
	"source" text NOT NULL,
	"rules_version" integer NOT NULL,
	"status" text NOT NULL,
	"round" integer,
	"root" text,
	"snapshot_block" bigint NOT NULL,
	"snapshot_at" timestamp with time zone NOT NULL,
	"asset" text NOT NULL,
	"asset_decimals" integer NOT NULL,
	"pot" numeric(78, 0) NOT NULL,
	"total" numeric(78, 0) NOT NULL,
	"weighted_total" numeric(78, 0) NOT NULL,
	"holders" integer NOT NULL,
	"paid" numeric(78, 0) DEFAULT '0' NOT NULL,
	"posted_hash" text,
	"posted_at" timestamp with time zone,
	"payable_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "evm_rounds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "evm_transfers" (
	"chain" text NOT NULL,
	"transaction" text NOT NULL,
	"log_index" integer NOT NULL,
	"coin" text NOT NULL,
	"block" bigint NOT NULL,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	CONSTRAINT "evm_transfers_chain_transaction_log_index_pk" PRIMARY KEY("chain","transaction","log_index")
);
--> statement-breakpoint
ALTER TABLE "evm_transfers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "evm_posted_roots_coin_idx" ON "evm_posted_roots" USING btree ("chain","coin");--> statement-breakpoint
CREATE INDEX "evm_round_claims_wallet_idx" ON "evm_round_claims" USING btree ("chain","wallet");--> statement-breakpoint
CREATE INDEX "evm_rounds_mint_idx" ON "evm_rounds" USING btree ("chain","mint");--> statement-breakpoint
CREATE INDEX "evm_rounds_status_idx" ON "evm_rounds" USING btree ("chain","status");--> statement-breakpoint
CREATE INDEX "evm_rounds_round_idx" ON "evm_rounds" USING btree ("chain","distributor","round");--> statement-breakpoint
CREATE INDEX "evm_transfers_coin_block_idx" ON "evm_transfers" USING btree ("chain","coin","block");