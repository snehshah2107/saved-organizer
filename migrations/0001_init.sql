CREATE TABLE IF NOT EXISTS categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  emoji       TEXT NOT NULL DEFAULT '📁',
  description TEXT NOT NULL DEFAULT '',
  sort_order  INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS posts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  url          TEXT NOT NULL UNIQUE,
  platform     TEXT NOT NULL DEFAULT 'web',
  title        TEXT,
  description  TEXT,
  author       TEXT,
  thumbnail    TEXT,
  note         TEXT,
  category_id  INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  tags         TEXT NOT NULL DEFAULT '[]',
  summary      TEXT,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | done | error
  error        TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_posts_category ON posts(category_id);
CREATE INDEX IF NOT EXISTS idx_posts_created  ON posts(created_at DESC);

INSERT OR IGNORE INTO categories (name, emoji, description, sort_order) VALUES
  ('AI',              '🤖', 'Artificial intelligence, LLMs, ChatGPT/Claude, ML, AI tools and prompts', 10),
  ('Salesforce',      '☁️', 'Salesforce platform, Apex, Flows, Agentforce, admin/dev tips, CRM', 20),
  ('Workouts',        '💪', 'Exercise routines, gym, fitness, running, mobility, training tips', 30),
  ('Recipes',         '🍳', 'Food recipes, cooking techniques, meal prep, baking', 40),
  ('Kids Activities', '🧸', 'Activities, crafts, games, learning and parenting ideas for kids', 50),
  ('Other',           '📌', 'Anything that does not fit another category', 999);
