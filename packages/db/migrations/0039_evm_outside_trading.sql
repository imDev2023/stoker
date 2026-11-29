CREATE TABLE "evm_outside_cursors" (
	"chain" text NOT NULL,
	"factory" text NOT NULL,
	"indexed_block" bigint NOT NULL,
	"indexed_block_time" timestamp with time zone,
	"checked_at" timestamp with time zone,
	CONSTRAINT "evm_outside_cursors_chain_factory_pk" PRIMARY KEY("chain","factory")
);
--> statement-breakpoint
ALTER TABLE "evm_outside_cursors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "evm_outside_pools" (
	"chain" text NOT NULL,
	"pool" text NOT NULL,
	"venue" text NOT NULL,
	"coin" text NOT NULL,
	"paired_with" text NOT NULL,
	"coin_is_currency0" boolean NOT NULL,
	"created_block" bigint NOT NULL,
	"created_transaction" text NOT NULL,
	CONSTRAINT "evm_outside_pools_chain_pool_pk" PRIMARY KEY("chain","pool")
);
--> statement-breakpoint
ALTER TABLE "evm_outside_pools" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "evm_outside_trades" (
	"chain" text NOT NULL,
	"pool" text NOT NULL,
	"coin" text NOT NULL,
	"transaction" text NOT NULL,
	"log_index" integer NOT NULL,
	"block" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	"coin_amount" numeric(78, 0) NOT NULL,
	CONSTRAINT "evm_outside_trades_chain_transaction_log_index_pk" PRIMARY KEY("chain","transaction","log_index")
);
--> statement-breakpoint
ALTER TABLE "evm_outside_trades" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "evm_outside_pools_coin" ON "evm_outside_pools" USING btree ("chain","coin");--> statement-breakpoint
CREATE INDEX "evm_outside_trades_coin" ON "evm_outside_trades" USING btree ("chain","coin","block_time");