ALTER TABLE businesses ADD COLUMN practitioner_name TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN specialty TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN practice_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN address TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN city TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN region TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN latitude REAL;
ALTER TABLE businesses ADD COLUMN longitude REAL;
ALTER TABLE businesses ADD COLUMN accent_color TEXT NOT NULL DEFAULT '#0f766e';
ALTER TABLE businesses ADD COLUMN listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1));
ALTER TABLE businesses ADD COLUMN privacy_notice TEXT NOT NULL DEFAULT '';
ALTER TABLE business_settings ADD COLUMN booking_horizon_days INTEGER NOT NULL DEFAULT 60;
ALTER TABLE bookings ADD COLUMN reminder_sent_at TEXT;

CREATE TABLE IF NOT EXISTS availability_blocks (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Unavailable',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (start_utc < end_utc)
);

CREATE INDEX IF NOT EXISTS idx_availability_blocks_business_time
  ON availability_blocks(business_id, start_utc, end_utc);

UPDATE businesses
SET practitioner_name = name
WHERE practitioner_name = '' AND name <> 'Artemis Booking';
