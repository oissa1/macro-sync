-- Optional portion weight (grams) on saved meals and synced nutrition entries
ALTER TABLE saved_meals ADD COLUMN serving_weight_g REAL;
ALTER TABLE nutrition_entries ADD COLUMN weight_g REAL;
