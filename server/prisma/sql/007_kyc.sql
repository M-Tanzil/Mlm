-- KYC: PAN number on the document row, and a submitted-at time.
ALTER TABLE kyc_documents ADD COLUMN IF NOT EXISTS doc_number TEXT;
ALTER TABLE kyc_documents ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_kyc_documents_member ON kyc_documents (member_id, doc_type, id DESC);