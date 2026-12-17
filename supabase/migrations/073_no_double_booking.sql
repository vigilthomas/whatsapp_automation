-- ============================================================
-- 073_no_double_booking.sql — two people can't take the same time
-- ============================================================
-- The app checks for a clash right before saving (findOverlap in
-- src/lib/appointments/server.ts, isFree for the WhatsApp assistant), but
-- two requests in the same instant can both pass that check. This trigger
-- makes the database the final word: it locks the doctor for the length of
-- the save, then refuses a booking that overlaps another one of theirs.
--
-- A trigger rather than an exclusion constraint, because a constraint
-- can't be added while older rows already overlap. Existing appointments
-- are left alone; only new bookings and changes of doctor, time or a
-- cancelled booking being restored are checked.
--
-- Same rule as the app: cancelled bookings don't count, touching
-- end/start is fine, service buffers are not enforced here.
-- Refusals use SQLSTATE 23P01 (exclusion_violation), which the app turns
-- into "that time was just taken".
--
-- Run after 072. Safe to run more than once.

CREATE OR REPLACE FUNCTION prevent_double_booking()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.doctor_id IS NULL OR NEW.status = 'cancelled' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
    AND NEW.doctor_id IS NOT DISTINCT FROM OLD.doctor_id
    AND NEW.starts_at = OLD.starts_at
    AND NEW.ends_at = OLD.ends_at
    AND OLD.status <> 'cancelled'
  THEN
    RETURN NEW;
  END IF;

  -- One save at a time per doctor; released when the transaction ends.
  PERFORM pg_advisory_xact_lock(hashtextextended('appointments:' || NEW.doctor_id::text, 0));

  IF EXISTS (
    SELECT 1
    FROM appointments a
    WHERE a.account_id = NEW.account_id
      AND a.doctor_id = NEW.doctor_id
      AND a.id <> NEW.id
      AND a.status <> 'cancelled'
      AND a.starts_at < NEW.ends_at
      AND a.ends_at > NEW.starts_at
  ) THEN
    RAISE EXCEPTION 'That person is already booked at that time.' USING ERRCODE = '23P01';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_no_double_booking ON appointments;
CREATE TRIGGER appointments_no_double_booking
  BEFORE INSERT OR UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION prevent_double_booking();

NOTIFY pgrst, 'reload schema';
