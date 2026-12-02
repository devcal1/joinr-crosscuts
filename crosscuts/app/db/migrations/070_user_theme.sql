-- 0.2.30 (Todd 2026-12-02, docs/plans/theme-plan.md): per-user light / dark mode. The choice belongs to
-- the login, so it follows the person to any device. Additive only: one new column, every existing
-- user stays on dark (today's look).

ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark','light'));
