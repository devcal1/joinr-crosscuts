-- 0.2.31 (Todd 2026-12-04, docs/plans/theme-teal-plan.md): Teal mode, a third look (lavender ground, teal
-- accent) that behaves like Light. Migration 070's check allows only dark and light and SQLite cannot change
-- a check in place, so Teal is stored as theme 'light' plus this variant. Additive only: one new nullable
-- column, every existing user keeps today's look (NULL).

ALTER TABLE users ADD COLUMN theme_variant TEXT CHECK (theme_variant IS NULL OR theme_variant IN ('teal'));
