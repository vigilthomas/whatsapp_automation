-- ============================================================
-- 075_booking_tokens.sql — a token for every booking
-- ============================================================
-- Every appointment gets a token when it's saved:
--
--   DTC-ALU-26-0001   clinic code - branch code - year - number
--   DTC-26-0001       one branch: clinic code - year - number
--
-- * Clinic code: Settings → Clinic (clinic_settings.config ->> 'code').
--   Left out while it's empty.
-- * Branch code: Master → Branches (branches.code). Empty → the first
--   three letters of the branch name (Aluva → ALU). Left out when the
--   business has one active branch, or the booking has no branch.
-- * Year: the year it was booked, in the business's time zone
--   (booking_settings.config ->> 'timezone', default Asia/Kolkata).
-- * Number: from 0001, counted separately for each code and year, so each
--   branch starts again at 0001 every year. Past 9999 it just gets longer.
--
-- A token never changes once given, even if the codes or the booking's
-- branch change later. Numbers come from a counter row that is locked
-- while it's taken, so two bookings saved at the same moment can't share
-- one. Cancelled bookings keep theirs; numbers aren't reused.
--
-- Existing appointments get tokens too, oldest booking first.
--
-- Run after 074. Safe to run more than once.

ALTER TABLE branches ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS token TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS appointments_token_uq
  ON appointments (account_id, token) WHERE token IS NOT NULL;

-- Last number given per account, code and year. Written only by the
-- function below (SECURITY DEFINER); nobody reads it directly.
CREATE TABLE IF NOT EXISTS appointment_token_counters (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  prefix TEXT NOT NULL,
  year INTEGER NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, prefix, year)
);
ALTER TABLE appointment_token_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON appointment_token_counters FROM anon, authenticated;

/** Letters and digits only, upper case, at most 6; '' when nothing's left. */
CREATE OR REPLACE FUNCTION token_code(raw TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT left(upper(regexp_replace(coalesce(raw, ''), '[^A-Za-z0-9]', '', 'g')), 6)
$$;

CREATE OR REPLACE FUNCTION next_appointment_token(p_account UUID, p_branch UUID, p_booked TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  tz TEXT;
  clinic TEXT;
  v_branch TEXT := '';
  v_prefix TEXT;
  yy INTEGER;
  n INTEGER;
BEGIN
  SELECT config ->> 'timezone' INTO tz FROM booking_settings WHERE account_id = p_account;
  -- An unknown zone name would make every booking fail to save.
  IF tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = tz) THEN
    tz := 'Asia/Kolkata';
  END IF;

  SELECT token_code(config ->> 'code') INTO clinic FROM clinic_settings WHERE account_id = p_account;

  IF p_branch IS NOT NULL AND (
    SELECT count(*) FROM branches
    WHERE account_id = p_account AND is_active AND deleted_at IS NULL
  ) > 1 THEN
    SELECT coalesce(nullif(token_code(b.code), ''), left(token_code(b.name), 3)) INTO v_branch
    FROM branches b WHERE b.id = p_branch AND b.account_id = p_account;
  END IF;

  yy := extract(year FROM (coalesce(p_booked, now()) AT TIME ZONE tz))::INTEGER % 100;
  v_prefix := concat_ws('-', nullif(clinic, ''), nullif(v_branch, ''));

  INSERT INTO appointment_token_counters AS c (account_id, prefix, year, last_number)
  VALUES (p_account, v_prefix, yy, 1)
  ON CONFLICT (account_id, prefix, year) DO UPDATE SET last_number = c.last_number + 1
  RETURNING last_number INTO n;

  RETURN concat_ws('-', nullif(v_prefix, ''), lpad(yy::TEXT, 2, '0'), CASE WHEN n > 9999 THEN n::TEXT ELSE lpad(n::TEXT, 4, '0') END);
END;
$$;
REVOKE ALL ON FUNCTION next_appointment_token(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION set_appointment_token()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.token IS NULL THEN
    NEW.token := next_appointment_token(NEW.account_id, NEW.branch_id, coalesce(NEW.created_at, now()));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_token ON appointments;
CREATE TRIGGER appointments_token
  BEFORE INSERT ON appointments
  FOR EACH ROW EXECUTE FUNCTION set_appointment_token();

-- Existing appointments, oldest booking first.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT id, account_id, branch_id, created_at FROM appointments
    WHERE token IS NULL
    ORDER BY created_at, id
  LOOP
    UPDATE appointments
    SET token = next_appointment_token(r.account_id, r.branch_id, r.created_at)
    WHERE id = r.id;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
