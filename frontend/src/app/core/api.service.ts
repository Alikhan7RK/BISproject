import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { EMPTY, Observable, catchError, expand, forkJoin, map, of, reduce, switchMap, timeout } from 'rxjs';

import { environment } from '../../environments/environment';
import { localDay } from './ui';
import {
  AiPlanResult,
  AiRecognition,
  BarcodeProduct,
  LabelReading,
  ManualProductInput,
  ChatMessage,
  ChatThread,
  Client,
  CoachAnswer,
  DayCalories,
  DaySummary,
  Dish,
  DishCategory,
  GlobalSearchResult,
  HealthProfile,
  HealthProfileInput,
  Meal,
  MealPlanEntry,
  MealType,
  NutritionGoal,
  Paginated,
  PlanSummary,
  Prediction,
  PublicUser,
  Recommendation,
  WaterDay,
} from './models';

const BARCODE_TIMEOUT_MS = 15_000; // the backend waits max 8 s for Open Food Facts
const GEMINI_TIMEOUT_MS = 30_000; // Gemini second opinion: after this our own model works alone

/** All calls to the NutriScan REST API in one place. */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);
  private api = environment.apiUrl;

  // Dishes
  categories() {
    return this.http.get<DishCategory[]>(`${this.api}/categories/`);
  }
  dishes(search = '', category?: number) {
    let params = new HttpParams().set('search', search);
    if (category) params = params.set('category', category);
    return this.http.get<Paginated<Dish>>(`${this.api}/dishes/`, { params });
  }
  /**
   * ALL matching dishes, not only the first page: the API returns 20 per page, so we read page 1,
   * then ask for the remaining pages at the same time and glue the results together.
   */
  allDishes(search = '', category?: number): Observable<Dish[]> {
    let params = new HttpParams().set('search', search);
    if (category) params = params.set('category', category);
    const page = (n: number) =>
      this.http.get<Paginated<Dish>>(`${this.api}/dishes/`, { params: params.set('page', n) });
    return page(1).pipe(
      switchMap((first) => {
        const pages = Math.ceil(first.count / (first.results.length || 1));
        if (!first.next || pages <= 1) return of(first.results);
        const rest = Array.from({ length: pages - 1 }, (_, i) => page(i + 2));
        return forkJoin(rest).pipe(map((more) => first.results.concat(...more.map((p) => p.results))));
      }),
    );
  }
  dish(id: number) {
    return this.http.get<Dish>(`${this.api}/dishes/${id}/`);
  }

  // Meals
  meals(date?: string, search = '') {
    let params = new HttpParams().set('search', search);
    if (date) params = params.set('date', date);
    return this.http.get<Paginated<Meal>>(`${this.api}/meals/`, { params });
  }
  createMeal(data: {
    dish: number;
    portion_grams: number;
    meal_type: MealType;
    eaten_at: string;
    ai_confidence?: number | null;
    photo?: File | null;
  }) {
    const form = new FormData();
    form.append('dish', String(data.dish));
    form.append('portion_grams', String(data.portion_grams));
    form.append('meal_type', data.meal_type);
    form.append('eaten_at', data.eaten_at);
    if (data.ai_confidence != null) form.append('ai_confidence', String(data.ai_confidence));
    if (data.photo) form.append('photo', data.photo);
    return this.http.post<Meal>(`${this.api}/meals/`, form);
  }
  /**
   * All my meals eaten on or after `start` (YYYY-MM-DD), newest first. The list is paginated
   * (20 per page) and sorted newest first, so we read page after page until a page reaches
   * a meal older than `start` (or there are no more pages). Used by Analytics (up to 90 days).
   */
  mealsSince(start: string): Observable<Meal[]> {
    // Page numbers, not the absolute `next` URL: the interceptor adds the token only to apiUrl requests
    let n = 1;
    const page = () =>
      this.http.get<Paginated<Meal>>(`${this.api}/meals/`, { params: new HttpParams().set('page', n++) });
    const isOld = (m: Meal) => localDay(m.eaten_at) < start;
    return page().pipe(
      // keep loading the next page while this page is still inside the period
      expand((p) => (p.next && !p.results.some(isOld) ? page() : EMPTY)),
      reduce((all, p) => all.concat(p.results), [] as Meal[]),
      map((all) => all.filter((m) => !isOld(m))),
    );
  }
  deleteMeal(id: number) {
    return this.http.delete(`${this.api}/meals/${id}/`);
  }
  summary(date?: string) {
    const params = date ? new HttpParams().set('date', date) : undefined;
    return this.http.get<DaySummary>(`${this.api}/meals/summary/`, { params });
  }
  /** Calories per day for the last `days` days, oldest first. */
  weekly(days = 7) {
    return this.http.get<DayCalories[]>(`${this.api}/meals/weekly/`, {
      params: new HttpParams().set('days', days),
    });
  }

  // Weekly meal planner (own entries only)
  /** Entries of the 7 days from `start` (a Monday, YYYY-MM-DD). */
  plan(start: string) {
    return this.http.get<MealPlanEntry[]>(`${this.api}/plan/`, { params: new HttpParams().set('start', start) });
  }
  /** Planned kcal per day for 7 days from `start` + the daily goal. */
  planSummary(start: string) {
    return this.http.get<PlanSummary>(`${this.api}/plan/summary/`, { params: new HttpParams().set('start', start) });
  }
  /** portion_grams left out = the dish's usual portion. */
  addPlanEntry(data: { date: string; meal_type: MealType; dish: number; portion_grams?: number }) {
    return this.http.post<MealPlanEntry>(`${this.api}/plan/`, data);
  }
  updatePlanEntry(id: number, data: { portion_grams: number }) {
    return this.http.patch<MealPlanEntry>(`${this.api}/plan/${id}/`, data);
  }
  deletePlanEntry(id: number) {
    return this.http.delete(`${this.api}/plan/${id}/`);
  }
  /** "Log this meal": the backend creates the Meal and returns the entry with is_logged = true. */
  logPlanEntry(id: number) {
    return this.http.post<MealPlanEntry>(`${this.api}/plan/${id}/log/`, {});
  }
  /** Fills the empty meals of `date` (Gemini, or the rule-based plan). Can take up to ~20 s. */
  aiPlan(date: string) {
    return this.http.post<AiPlanResult>(`${this.api}/plan/ai/`, { date }).pipe(timeout(GEMINI_TIMEOUT_MS));
  }

  // Goal
  goal() {
    return this.http.get<NutritionGoal>(`${this.api}/goal/`);
  }
  updateGoal(data: Partial<NutritionGoal>) {
    return this.http.patch<NutritionGoal>(`${this.api}/goal/`, data);
  }

  /** Health profile (height, birth date...). null if not filled in yet (404) or the endpoint is missing. */
  healthProfile(): Observable<HealthProfile | null> {
    return this.http.get<HealthProfile>(`${this.api}/profile/health/`).pipe(catchError(() => of(null)));
  }

  // Water (sprint endpoint): null if it does not exist yet or fails, so the card just stays hidden
  water(date: string): Observable<WaterDay | null> {
    return this.http
      .get<WaterDay>(`${this.api}/water/`, { params: new HttpParams().set('date', date) })
      .pipe(catchError(() => of(null)));
  }

  // AI coach (Gemini, called only from Django). Errors are handled by the page (calm message).
  coach(message: string) {
    return this.http.post<CoachAnswer>(`${this.api}/ai/coach/`, { message });
  }

  /**
   * Saves the onboarding answers. The endpoint may not exist yet (sprint): any error -> null,
   * so onboarding never gets stuck on it (the plan is already saved with updateGoal()).
   */
  saveHealthProfile(data: HealthProfileInput): Observable<unknown> {
    return this.http.put(`${this.api}/profile/health/`, data).pipe(catchError(() => of(null)));
  }

  /**
   * Gemini's second opinion (called in parallel with recognize()). Gemini can be slow, so we give
   * up after 30 s; the page treats every error (503, 404, timeout) as "no second opinion".
   */
  aiRecognize(photo: File) {
    const form = new FormData();
    form.append('photo', photo);
    return this.http.post<AiRecognition>(`${this.api}/ai/recognize/`, form).pipe(timeout(GEMINI_TIMEOUT_MS));
  }

  /** Saves Gemini's answer as a dish ("Other" category; reused if the name exists) so it can be logged. */
  createAiDish(g: AiRecognition) {
    return this.http.post<Dish>(`${this.api}/ai/dishes/`, {
      name: g.name,
      name_ru: g.name_ru ?? '',
      name_kk: g.name_kk ?? '',
      calories_100g: g.calories_100g,
      protein_100g: g.protein_100g,
      fat_100g: g.fat_100g,
      carbs_100g: g.carbs_100g,
    });
  }

  /** Packaged product by barcode (Open Food Facts via our backend). 404 = unknown, 503 = no internet. */
  barcode(code: string) {
    return this.http.get<BarcodeProduct>(`${this.api}/barcode/${code}/`).pipe(timeout(BARCODE_TIMEOUT_MS));
  }

  /** Creates (or reuses) the dish for this barcode, so it can be logged like any dish. */
  addBarcodeDish(code: string) {
    return this.http.post<Dish>(`${this.api}/barcode/${code}/add/`, {});
  }

  /** An unknown product typed in from its label: creates the dish with this barcode (reused if it exists). */
  addManualBarcodeDish(product: ManualProductInput) {
    return this.http.post<Dish>(`${this.api}/barcode/add/`, product);
  }

  /** Gemini reads a nutrition label photo (503 = AI busy / quota out, 422 = no label on the photo). */
  aiLabel(photo: File) {
    const form = new FormData();
    form.append('photo', photo);
    return this.http.post<LabelReading>(`${this.api}/ai/label/`, form).pipe(timeout(GEMINI_TIMEOUT_MS));
  }

  // AI food recognition
  recognize(photo: File) {
    const form = new FormData();
    form.append('photo', photo);
    return this.http.post<{ predictions: Prediction[] }>(`${this.api}/ml/recognize/`, form);
  }
  modelStatus() {
    return this.http.get<{ ready: boolean; classes?: number; detail?: string }>(`${this.api}/ml/status/`);
  }

  // Recommendations & nutritionists
  /** Optional clientId: a nutritionist's recommendations for one client. */
  recommendations(clientId?: number) {
    const params = clientId ? new HttpParams().set('client', clientId) : undefined;
    return this.http.get<Paginated<Recommendation>>(`${this.api}/recommendations/`, { params });
  }
  createRecommendation(data: { client: number; title: string; text: string }) {
    return this.http.post<Recommendation>(`${this.api}/recommendations/`, data);
  }
  markRecommendationRead(id: number) {
    return this.http.post<Recommendation>(`${this.api}/recommendations/${id}/mark_read/`, {});
  }
  nutritionists(search = '') {
    return this.http.get<Paginated<PublicUser>>(`${this.api}/auth/nutritionists/`, {
      params: new HttpParams().set('search', search),
    });
  }
  clients() {
    return this.http.get<Paginated<Client>>(`${this.api}/clients/`);
  }
  client(clientId: number) {
    return this.http.get<Client>(`${this.api}/clients/${clientId}/`);
  }
  /** Client's meals for the last `days` days, newest first (not paginated). */
  clientMeals(clientId: number, days = 7) {
    return this.http.get<Meal[]>(`${this.api}/clients/${clientId}/meals/`, {
      params: new HttpParams().set('days', days),
    });
  }

  // Chat between a user and their nutritionist (the backend returns 404 for anyone else)
  chatThreads() {
    return this.http.get<ChatThread[]>(`${this.api}/chat/threads/`);
  }
  /** Messages oldest first. afterId: only newer ones (polling). Opening the chat marks incoming as read. */
  chatMessages(otherId: number, afterId?: number) {
    const params = afterId ? new HttpParams().set('after', afterId) : undefined;
    return this.http.get<ChatMessage[]>(`${this.api}/chat/${otherId}/messages/`, { params });
  }
  sendChatMessage(otherId: number, text: string) {
    return this.http.post<ChatMessage>(`${this.api}/chat/${otherId}/messages/`, { text });
  }
  chatUnreadCount() {
    return this.http.get<{ count: number }>(`${this.api}/chat/unread_count/`);
  }

  // Global search: dishes, my meals, nutritionists
  search(q: string) {
    return this.http.get<GlobalSearchResult>(`${this.api}/search/`, { params: new HttpParams().set('q', q) });
  }
}
