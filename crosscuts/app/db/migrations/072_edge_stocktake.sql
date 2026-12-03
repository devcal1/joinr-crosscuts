-- 0.2.32 (Todd, 2026-12-04): the Edge stocktake page (/edges.html), a copy of the Board stocktake
-- with its own separate data. Edge tape is counted in whole rolls. Additive only; starts empty
-- (Ordering or the Workshop Manager fills in the edge list on the page's List tab).

CREATE TABLE edges (
  id INTEGER PRIMARY KEY,
  supplier TEXT NOT NULL DEFAULT '',
  thickness INTEGER CHECK (thickness IS NULL OR thickness > 0),   -- mm
  width INTEGER CHECK (width IS NULL OR width > 0),               -- mm
  name TEXT NOT NULL,
  finish TEXT NOT NULL DEFAULT '',
  colour TEXT NOT NULL DEFAULT '',
  price_cents INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),  -- per roll, ex GST
  on_hand INTEGER CHECK (on_hand IS NULL OR on_hand >= 0),        -- whole rolls; the count sets it
  on_hand_at TEXT,
  sort INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id)
);

CREATE TABLE edge_counts (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL UNIQUE,               -- YYYY-MM
  status TEXT NOT NULL CHECK (status IN ('open', 'counted')),
  counted_at TEXT,
  counted_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((status = 'open') = (counted_at IS NULL))
);

CREATE TABLE edge_count_lines (
  edge_count_id INTEGER NOT NULL REFERENCES edge_counts(id),
  edge_id INTEGER NOT NULL REFERENCES edges(id),
  supplier TEXT NOT NULL,                    -- copied from the edge when the line is first written
  thickness INTEGER,
  name TEXT NOT NULL,
  finish TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 0),     -- whole rolls
  PRIMARY KEY (edge_count_id, edge_id)
);
