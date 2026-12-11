-- 0.2.46 (docs/plans/dashboard-actions-plan.md, approved by Todd 2026-12-11): what each person pressed
-- on their dashboard today, so the line stays with its Undo after a reload. For a planner item
-- (item_key 'plan:...') the row is the tick itself, and it is theirs alone. Additive only.
CREATE TABLE dashboard_done (
  user_id INTEGER NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,          -- the Sydney date it was pressed
  item_key TEXT NOT NULL,     -- task:12, maint:12, order:12, stock:<type>:<id>, invoice:12, inspection:12, booking:12, plan:<event>
  item_json TEXT NOT NULL,    -- the line as it showed (lib/dashboarddone.js)
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day, item_key)
);
