-- ============================================================
-- 074_leave_without_login.sql — leave for staff who never sign in
-- ============================================================
-- A leave belonged to a login (user_leaves.user_id), so a doctor or
-- stylist without one couldn't be given leave, and WhatsApp kept offering
-- them on their days off. A leave now belongs to a user OR directly to a
-- bookable person (doctors.id). The app writes doctor_id only for someone
-- without a login; it still counts if they get a login later.
--
-- The data-access rule from 063 follows: such a leave sits at the
-- doctor's branch, and is "own" for the login behind the doctor, if any.
--
-- Until this has run, leave for people with a login works as before and
-- saving one for someone without a login is refused with a clear message.
--
-- Run after 073. Safe to run more than once.

ALTER TABLE user_leaves ADD COLUMN IF NOT EXISTS doctor_id UUID REFERENCES doctors(id) ON DELETE CASCADE;
ALTER TABLE user_leaves ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE user_leaves DROP CONSTRAINT IF EXISTS user_leaves_one_person;
ALTER TABLE user_leaves ADD CONSTRAINT user_leaves_one_person
  CHECK (num_nonnulls(user_id, doctor_id) = 1);

CREATE INDEX IF NOT EXISTS user_leaves_doctor_idx
  ON user_leaves (doctor_id) WHERE deleted_at IS NULL AND doctor_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.leave_in_scope(p_account UUID, p_user UUID, p_doctor UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_user IS NOT NULL THEN leave_in_scope(p_account, p_user)
    ELSE data_scope_allows(
      p_account, 'leaves',
      (SELECT branch_id FROM doctors WHERE id = p_doctor AND account_id = p_account),
      (SELECT user_id FROM doctors WHERE id = p_doctor AND account_id = p_account)
    )
  END;
$$;
ALTER FUNCTION public.leave_in_scope(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.leave_in_scope(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_in_scope(UUID, UUID, UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS user_leaves_scope ON user_leaves;
CREATE POLICY user_leaves_scope ON user_leaves
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (leave_in_scope(account_id, user_id, doctor_id));

NOTIFY pgrst, 'reload schema';
