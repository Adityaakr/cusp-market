-- The gateway's signed clock for each answer (cusp.timing.v1, sdk/src/receipt-v1.ts): when the request arrived, was
-- sent to the node, and when the first and last token were relayed, tied to the receipt hash. GET /v1/generation and
-- POST /v1/receipts/verify hand it out beside the receipt.
ALTER TABLE requests ADD COLUMN timing_sig TEXT;
