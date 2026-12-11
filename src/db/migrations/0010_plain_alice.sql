CREATE TABLE "payment_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'OPEN' NOT NULL,
	"subject_key" text NOT NULL,
	"auto_refundable" boolean DEFAULT false NOT NULL,
	"order_id" uuid,
	"stripe_checkout_session_id" text,
	"stripe_payment_intent_id" text,
	"expected_amount_cents" integer,
	"expected_currency" text,
	"paid_amount_cents" integer,
	"paid_currency" text,
	"customer_email" text,
	"reason" text NOT NULL,
	"refund_idempotency_key" text NOT NULL,
	"stripe_refund_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"customer_notified_at" timestamp with time zone,
	"resolution_note" text,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_exceptions_kind_subject_unique" ON "payment_exceptions" USING btree ("kind","subject_key");