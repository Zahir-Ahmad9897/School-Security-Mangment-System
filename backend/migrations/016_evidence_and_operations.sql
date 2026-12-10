CREATE TABLE biometric_operations (
  id UUID PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  identity_record_id UUID NOT NULL REFERENCES biometric_identity_records(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE RESTRICT,
  operation TEXT NOT NULL CHECK (operation IN ('delete')),
  state TEXT NOT NULL CHECK (state IN ('requested','vector_deleted','completed','failed')),
  requested_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(identity_record_id, operation)
);

CREATE INDEX biometric_operations_recovery_idx
  ON biometric_operations(state, updated_at) WHERE state <> 'completed';

ALTER TABLE organization_entitlements
  ADD COLUMN tier TEXT NOT NULL DEFAULT 'standard'
    CHECK (tier IN ('starter','standard','enterprise')),
  ADD COLUMN limits JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE organization_entitlements ADD CONSTRAINT entitlement_limits_object_check
  CHECK (jsonb_typeof(limits) = 'object');
