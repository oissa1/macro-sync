export interface NutritionEntryRow {
  id: string;
  date: string;
  start_time: string;
  end_time: string | null;
  name: string;
  meal_type: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  source_app: string | null;
  deleted: number;
  updated_at: string;
}

export interface WeightEntryRow {
  id: string;
  date: string;
  recorded_at: string;
  weight_kg: number;
  source_app: string | null;
  deleted: number;
  updated_at: string;
}

export interface DailyTargetRow {
  day_of_week: number;
  day_type: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  updated_at: string;
}

export interface ExpenditureRow {
  date: string;
  expenditure_kcal: number | null;
  trend_weight_kg: number | null;
  scale_weight_kg: number | null;
  goal_type: string | null;
  goal_rate_kg_per_week: number | null;
  target_weight_kg: number | null;
  updated_at: string;
}

export type PendingWriteKind =
  | "nutrition"
  | "weight"
  | "delete_nutrition"
  | "update_nutrition";

export interface PendingWriteRow {
  id: string;
  kind: PendingWriteKind;
  payload_json: string;
  status: "pending" | "applied" | "failed";
  hc_record_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PendingNutritionPayload {
  name: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams: number;
  mealType?: string;
  date: string;
  startTime: string;
}

export interface PendingDeleteNutritionPayload {
  hcRecordId: string;
}

export interface PendingUpdateNutritionPayload {
  hcRecordId: string;
  date: string;
  startTime: string;
  endTime?: string;
  name: string;
  mealType?: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams?: number;
}

export interface PendingWeightPayload {
  weightKg: number;
  date: string;
  recordedAt: string;
}

export interface AuthContext {
  userId: string;
  clientId: string;
  scopes: Set<string>;
}

export interface DeviceAuthContext {
  userId: string;
  email: string;
  name: string | null;
  tokenHash: string;
}

export interface WebSessionUser {
  userId: string;
  email: string;
  name: string;
}
