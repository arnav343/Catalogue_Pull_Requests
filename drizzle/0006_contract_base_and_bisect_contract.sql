ALTER TABLE "bisect_runs" ADD COLUMN "top_contract_id" integer;--> statement-breakpoint
ALTER TABLE "channel_contracts" ADD COLUMN "base_version" integer;--> statement-breakpoint
ALTER TABLE "bisect_runs" ADD CONSTRAINT "bisect_runs_top_contract_id_channel_contracts_id_fk" FOREIGN KEY ("top_contract_id") REFERENCES "public"."channel_contracts"("id") ON DELETE no action ON UPDATE no action;