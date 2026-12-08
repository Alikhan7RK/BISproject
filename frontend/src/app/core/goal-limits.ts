import { NutritionGoal } from './models';

/** Goal fields with limits (the API names). */
export type GoalField = 'daily_calories' | 'daily_protein' | 'daily_fat' | 'daily_carbs';

// Allowed daily goals (min, max). Same numbers as GOAL_LIMITS in backend/nutrition/serializers.py.
export const GOAL_LIMITS: Record<GoalField, readonly [number, number]> = {
  daily_calories: [500, 8000], // kcal
  daily_protein: [1, 500], // g
  daily_fat: [1, 300], // g
  daily_carbs: [1, 1000], // g
};

export const GOAL_FIELDS = Object.keys(GOAL_LIMITS) as GoalField[];

/** A whole number inside [min, max] (number inputs give null when empty). */
export function goalValueValid(field: GoalField, value: number | null | undefined): boolean {
  const [min, max] = GOAL_LIMITS[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** Fields of a goal that are out of range (empty list = OK to save). */
export function invalidGoalFields(goal: Partial<Pick<NutritionGoal, GoalField>>): GoalField[] {
  return GOAL_FIELDS.filter((f) => !goalValueValid(f, goal[f]));
}

/** Params for the 'macros.invalid' message ("calories 500–8,000 kcal, protein 1–500 g, ..."). */
export function goalLimitParams(fmt: (n: number) => string) {
  return {
    kcalMin: fmt(GOAL_LIMITS.daily_calories[0]),
    kcalMax: fmt(GOAL_LIMITS.daily_calories[1]),
    p: fmt(GOAL_LIMITS.daily_protein[1]),
    f: fmt(GOAL_LIMITS.daily_fat[1]),
    c: fmt(GOAL_LIMITS.daily_carbs[1]),
  };
}

/** Goal fields named in a DRF 400 answer ({"daily_carbs": ["Ensure this value ..."]}). */
export function goalFieldsFromError(err: unknown): GoalField[] {
  const body = (err as { status?: number; error?: unknown })?.error;
  if ((err as { status?: number })?.status !== 400 || !body || typeof body !== 'object') return [];
  return GOAL_FIELDS.filter((f) => f in body);
}
