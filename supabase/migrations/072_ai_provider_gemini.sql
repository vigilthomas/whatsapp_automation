-- ============================================================
-- 072: Google Gemini as an AI reply provider.
--
-- The AI assistant (src/lib/ai-chat/provider.ts) calls Gemini through
-- Google's OpenAI-compatible endpoint with the business's own key from
-- aistudio.google.com. Widens the provider CHECKs from 065 to allow it.
-- Safe to run more than once.
-- ============================================================

ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_provider_check;
ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'gemini', 'groq', 'nvidia', 'ollama'));

DO $$
BEGIN
  IF to_regclass('public.ai_usage_log') IS NOT NULL THEN
    ALTER TABLE ai_usage_log DROP CONSTRAINT IF EXISTS ai_usage_log_provider_check;
    ALTER TABLE ai_usage_log
      ADD CONSTRAINT ai_usage_log_provider_check
      CHECK (provider IN ('openai', 'anthropic', 'gemini', 'groq', 'nvidia', 'ollama'));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
