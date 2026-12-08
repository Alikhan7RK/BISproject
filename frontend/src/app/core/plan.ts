import { ActivityLevel, GoalType } from './models';

/** Answers from onboarding that the formula needs. */
export interface PlanInput {
  sex: 'male' | 'female';
  birthYear: number;
  heightCm: number;
  weightKg: number;
  activity: ActivityLevel;
  goal: GoalType;
}

/** The daily plan + the numbers behind it, so the UI can show "BMR × factor − 500". */
export interface Plan {
  age: number;
  bmr: number; // kcal the body burns at rest
  factor: number; // activity multiplier
  tdee: number; // bmr × factor = kcal burned in a normal day
  adjust: number; // −500 lose, 0 keep, +300 gain
  kcal: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
  water_ml: number;
}

export const ACTIVITY_FACTOR: Record<ActivityLevel, number> = { low: 1.2, moderate: 1.55, high: 1.725 };
export const GOAL_ADJUST: Record<GoalType, number> = { lose: -500, keep: 0, gain: 300 };
const MIN_KCAL = { male: 1500, female: 1200 }; // safety floor: never suggest starving
const FAT_SHARE = 0.28; // 28% of calories from fat
const WATER_ML_PER_KG = 33;

/**
 * Same formula as the backend's calculate_plan() (docs/UPGRADE_PLAN.md "Plan calculation").
 * Mifflin-St Jeor: BMR = 10·weight + 6.25·height − 5·age + 5 (men) / −161 (women).
 * Age = full years this year (onboarding asks only for the birth year).
 */
export function calculatePlan(p: PlanInput): Plan {
  const age = new Date().getFullYear() - p.birthYear;
  const bmr = 10 * p.weightKg + 6.25 * p.heightCm - 5 * age + (p.sex === 'male' ? 5 : -161);
  const factor = ACTIVITY_FACTOR[p.activity];
  const tdee = bmr * factor;
  const adjust = GOAL_ADJUST[p.goal];
  const kcal = Math.max(Math.round(tdee + adjust), MIN_KCAL[p.sex]);
  const protein = p.weightKg * (p.goal === 'lose' ? 1.6 : 1.2); // more protein keeps muscle while losing
  const fat = (kcal * FAT_SHARE) / 9; // 1 g fat = 9 kcal
  const carbs = (kcal - protein * 4 - fat * 9) / 4; // the rest; 1 g protein/carbs = 4 kcal
  return {
    age,
    bmr: Math.round(bmr),
    factor,
    tdee: Math.round(tdee),
    adjust,
    kcal,
    protein_g: Math.round(protein),
    fat_g: Math.round(fat),
    carbs_g: Math.round(carbs),
    water_ml: Math.round(p.weightKg * WATER_ML_PER_KG),
  };
}
