-- 0.2.41 (docs/plans/agents-digest-plan.md, approved by Todd 2026-12-08): the Monday Ordering digest
-- (helper Release 2). Additive only.

-- One row per digest sent (or built by Send now). figures_json is what the code worked out; summary is
-- Claude's text over it, or the figures-only text when source = 'figures'. week is the Monday's date.
CREATE TABLE agent_digests (
  id INTEGER PRIMARY KEY,
  dept TEXT NOT NULL,
  week TEXT NOT NULL,
  figures_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('claude', 'figures')),
  bells INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER REFERENCES messages(id),
  forced INTEGER NOT NULL DEFAULT 0 CHECK (forced IN (0, 1)),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX agent_digests_dept ON agent_digests (dept, id);
-- The timer's digest goes out once a week at most; Send now (forced) may repeat.
CREATE UNIQUE INDEX agent_digests_one_a_week ON agent_digests (dept, week) WHERE forced = 0;

-- A message posted by a helper rather than a person. author_id stays a real login (the owner), since
-- it can't be empty without rebuilding the table; the Messages page shows "Ordering helper" when via
-- is 'ordering-helper', with link as an "Open" button.
ALTER TABLE messages ADD COLUMN via TEXT;
ALTER TABLE messages ADD COLUMN link TEXT;
