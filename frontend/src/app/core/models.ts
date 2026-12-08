// Types that mirror the Django REST API responses.

export type Role = 'user' | 'nutritionist' | 'admin';
export type Lang = 'en' | 'ru' | 'kk';
export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface Paginated<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface User {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  role: Role;
  preferred_language: Lang;
  avatar: string | null;
  bio: string;
  nutritionist: number | null;
  nutritionist_detail: PublicUser | null; // read only: name/avatar of the chosen nutritionist
}

/** Fields the user edits on the profile page (sent as multipart, together with the avatar file). */
export interface ProfileForm {
  first_name: string;
  last_name: string;
  email: string;
  bio: string;
  preferred_language: Lang;
}

export interface PublicUser {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  avatar: string | null;
  bio: string;
}

/** A nutritionist's client (GET /api/clients/ and /api/clients/:id/) */
export interface Client extends PublicUser {
  today_calories: number;
  daily_calories: number; // the client's goal
}

export interface DishCategory {
  id: number;
  name_en: string;
  name_ru: string;
  name_kk: string;
}

export interface Dish {
  id: number;
  category: DishCategory;
  name_en: string;
  name_ru: string;
  name_kk: string;
  ml_label: string | null;
  calories: string; // DecimalField comes as string, per 100 g
  protein: string;
  fat: string;
  carbs: string;
  default_portion_grams: number;
  image: string | null;
}

export interface Meal {
  id: number;
  dish: number;
  dish_detail: Dish;
  meal_type: MealType;
  portion_grams: number;
  photo: string | null;
  ai_confidence: number | null;
  note: string;
  eaten_at: string;
  created_at: string;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
}

export interface NutritionGoal {
  goal_type: GoalType;
  daily_calories: number;
  daily_protein: number;
  daily_fat: number;
  daily_carbs: number;
  weight_kg: string | null;
  updated_at: string;
}

export interface DaySummary {
  date: string;
  meals_count: number;
  totals: { calories: number; protein: number; fat: number; carbs: number };
  goal: NutritionGoal;
}

/** One day of GET /api/meals/weekly/ */
export interface DayCalories {
  date: string; // YYYY-MM-DD
  calories: number;
  goal: number;
}

export interface Prediction {
  label: string;
  confidence: number;
  dish: Dish | null;
}

export interface Recommendation {
  id: number;
  nutritionist: number;
  nutritionist_name: string;
  client: number;
  client_name: string;
  title: string;
  text: string;
  is_read: boolean;
  created_at: string;
}

export interface GlobalSearchResult {
  dishes: Dish[];
  meals: Meal[];
  nutritionists: PublicUser[];
}

/**
 * GET /api/profile/health/ (sprint, Nurasyl). Only the fields the frontend shows so far.
 * The endpoint may not exist yet: ApiService.healthProfile() then returns null.
 */
export interface HealthProfile {
  sex: 'male' | 'female' | null;
  birth_date: string | null; // YYYY-MM-DD
  height_cm: number | null;
  weight_kg: string | number | null;
  // Optional: filled by onboarding once the backend has them (used to prefill "Redo onboarding")
  target_weight_kg?: string | number | null;
  activity_level?: ActivityLevel | null;
  focus?: string[];
  restrictions?: string[]; // codes: gluten, dairy...
  conditions?: string[]; // codes: diabetes, hypertension...
  conditions_private?: boolean;
}

export type GoalType = 'lose' | 'keep' | 'gain';
export type ActivityLevel = 'low' | 'moderate' | 'high';

/** Body of PUT /api/profile/health/ (sprint, Nurasyl). See docs/UPGRADE_PLAN.md "API contract". */
export interface HealthProfileInput {
  sex: 'male' | 'female';
  birth_date: string; // YYYY-MM-DD
  height_cm: number;
  weight_kg: number;
  target_weight_kg: number;
  activity_level: ActivityLevel;
  goal_type: GoalType;
  focus: string[];
  restrictions: string[];
  conditions: string[];
  conditions_private: boolean;
  other_restrictions: string;
}

/** POST /api/ai/recognize/ (sprint, Nurasyl): Gemini's second opinion on a photo. */
export interface AiRecognition {
  name: string; // English, singular ("Banana")
  name_ru?: string | null;
  name_kk?: string | null;
  calories_100g: number;
  protein_100g: number;
  fat_100g: number;
  carbs_100g: number;
  matched_dish: Dish | null; // a dish from our catalog with the same name, if any
  is_food?: boolean; // false = no food on the photo; missing (older backend) means true
  source: 'gemini';
}

/**
 * GET /api/barcode/<code>/: a packaged product, from our own catalog (source "db") or Open Food Facts
 * ("off"). Values per 100 g, null = unknown. Not found = 404 {found: false, code}.
 */
export interface BarcodeProduct {
  found: true;
  source: 'db' | 'off';
  code: string;
  name: string; // English or the product's own name
  name_ru: string;
  name_kk: string;
  brand: string;
  image_url: string | null;
  calories_100g: number | null;
  protein_100g: number | null;
  fat_100g: number | null;
  carbs_100g: number | null;
  serving_g: number | null;
  matched_dish: Dish | null; // already in our catalog (added by someone before)
}

/** POST /api/barcode/add/: a product nobody knows yet, typed in by the user from the label. */
export interface ManualProductInput {
  code: string;
  name: string;
  calories_100g: number;
  protein_100g: number;
  fat_100g: number;
  carbs_100g: number;
  default_portion_grams: number;
}

/** POST /api/ai/label/: Gemini read the nutrition label (null = not printed / not readable). */
export interface LabelReading {
  name: string | null;
  kcal: number;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  per: '100g' | '100ml';
  source: 'gemini';
}

/** GET /api/water/?date= (sprint, Nurasyl). May not exist yet: ApiService.water() then returns null. */
export interface WaterDay {
  date: string;
  amount_ml: number;
  goal_ml: number;
}

/** POST /api/ai/coach/ (sprint, Nurasyl): Gemini answer in the user's language. */
export interface CoachAnswer {
  answer: string;
  source?: 'gemini' | 'basic'; // basic = rule-based tips when Gemini is not available
}

/** One chat message (GET/POST /api/chat/:otherId/messages/) */
export interface ChatMessage {
  id: number;
  sender: number;
  recipient: number;
  text: string;
  created_at: string;
  read_at: string | null;
  is_mine: boolean; // I sent it: drawn on the right
}

/** One conversation in GET /api/chat/threads/: the other person, newest message, my unread count */
export interface ChatThread {
  user: PublicUser;
  last_message: ChatMessage | null;
  unread: number;
}

/** One planned dish in the weekly meal planner (GET/POST /api/plan/, PATCH/DELETE /api/plan/:id/). */
export interface MealPlanEntry {
  id: number;
  date: string; // YYYY-MM-DD
  meal_type: MealType;
  dish: number;
  dish_detail: Dish;
  portion_grams: number;
  note: string;
  logged_meal: number | null; // the Meal created by "Log this meal"
  is_logged: boolean;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  created_at: string;
}

/** One day of GET /api/plan/summary/?start= */
export interface PlanDay {
  date: string;
  entries: number;
  logged: number;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
}

export interface PlanSummary {
  start: string;
  goal: number; // daily kcal goal
  days: PlanDay[]; // 7 days from start
}

/** POST /api/plan/ai/: the entries it added; source "basic" = rule-based plan (Gemini not available). */
export interface AiPlanResult {
  source: 'gemini' | 'basic';
  entries: MealPlanEntry[];
}
