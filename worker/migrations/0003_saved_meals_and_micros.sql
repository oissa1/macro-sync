-- Saved meals library (recipes, custom foods, and manual saved meals)
CREATE TABLE IF NOT EXISTS saved_meals (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  serving_label TEXT,
  calories REAL NOT NULL,
  protein_g REAL NOT NULL,
  carbs_g REAL NOT NULL,
  fat_g REAL NOT NULL,
  fiber_g REAL NOT NULL DEFAULT 0,
  sodium_mg REAL,
  saturated_fat_g REAL,
  sugar_g REAL,
  source TEXT NOT NULL DEFAULT 'manual',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_saved_meals_user_name ON saved_meals (user_id, name);

-- Optional label micronutrients on synced nutrition entries
ALTER TABLE nutrition_entries ADD COLUMN sodium_mg REAL;
ALTER TABLE nutrition_entries ADD COLUMN saturated_fat_g REAL;
ALTER TABLE nutrition_entries ADD COLUMN sugar_g REAL;
