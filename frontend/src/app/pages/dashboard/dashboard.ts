import { DatePipe } from '@angular/common';
import {
  Component, ElementRef, OnDestroy, OnInit, afterRenderEffect, computed, effect, inject, signal, untracked, viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Chart } from 'chart.js';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { DayCalories, DaySummary, Meal, MealType, PlanDay, WaterDay } from '../../core/models';
import { ThemeService } from '../../core/theme.service';
import { initial, localToday, mealTypeForNow, tintClass } from '../../core/ui';
import { CHART_FONT, WEEKDAY_KEYS, css, goalLinePlugin, parseDay } from '../../shared/chart';
import { LocalDatePipe } from '../../shared/date.pipe';
import { NUMBER_LOCALES, NumPipe, formatNumber } from '../../shared/num.pipe';

const GOAL_DATASET = 2; // index of the "Daily goal" dataset in the weekly chart

// Small rings (SVG units): % ring in the calories card and the macros donut
const MINI_R = 26;
const MINI_C = 2 * Math.PI * MINI_R;
const DONUT_R = 40;
const DONUT_C = 2 * Math.PI * DONUT_R;

// Sparkline box (SVG units) for "last 7 days" in the calories card
const SPARK_W = 200;
const SPARK_H = 54;

// Hero photo: the first of these dishes that has an image (Dish.image), else any salad photo, else a soft placeholder
const HERO_DISHES = ['greek_salad', 'caesar_salad'];

const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];

/** One bubble in the AI coach chat: our own text, or a translation key (intro, error). */
interface CoachMessage {
  from: 'me' | 'ai';
  text?: string;
  key?: string;
  error?: boolean;
  source?: 'gemini' | 'basic'; // small label under an answer
}

const COACH_INTRO: CoachMessage = { from: 'ai', key: 'coach.intro' };

/** The saved chat for this key, or just the intro (nothing saved yet, or broken data). */
function readCoachLog(key: string): CoachMessage[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved) && saved.length && saved.every((m) => m && (m.from === 'me' || m.from === 'ai'))) {
      return saved;
    }
  } catch {
    // invalid JSON: start fresh
  }
  return [COACH_INTRO];
}

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, FormsModule, TranslatePipe, DatePipe, NumPipe, LocalDatePipe],
  template: `
    <!-- Hero: headline + subline + button on the left, a big food photo on the right -->
    <section class="hero-v3 rise" [attr.aria-label]="'dashboard.today' | translate">
      <svg class="leaf leaf-1" width="54" height="54" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19C5 10 11 5 20 4c-1 9-6 15-15 15zM5 19l8-8" /></svg>
      <svg class="leaf leaf-2" width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19C5 10 11 5 20 4c-1 9-6 15-15 15zM5 19l8-8" /></svg>
      <svg class="leaf leaf-3" width="42" height="42" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19C5 10 11 5 20 4c-1 9-6 15-15 15zM5 19l8-8" /></svg>

      <div class="hero-copy">
        <span class="muted">{{ today | localDate: 'long' }}</span>
        <h1 class="hero-title">{{ greetingKey() | translate: { name: name() } }}</h1>
        <p class="hero-sub">
          {{ 'dashboard.heroSub' | translate }}
          @if (summary()) {
            <br />
            @if (left() >= 0) { {{ 'dashboard.kcalLeft' | translate: { n: (left() | num) } }} }
            @else { <span class="over-text">{{ 'dashboard.kcalOver' | translate: { n: (-left() | num) } }}</span> }
          }
        </p>
        <a class="btn pill hero-btn" routerLink="/add-meal">
          {{ 'dashboard.trackMeal' | translate }}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </a>
      </div>

      <div class="hero-photo">
        @if (heroImage(); as src) {
          <img [src]="src" alt="" (error)="heroImage.set(null)" />
        } @else {
          <!-- no dish photo on this computer: a soft green bowl instead -->
          <svg width="46%" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="M3 12h18a9 9 0 0 1-18 0zM9 12c0-3 1.5-5 4-6M12 12c.5-2 2-3.5 4-4" /></svg>
        }
      </div>
    </section>

    <!-- Three cards: calories, macros, water -->
    <div class="stat-row">
      <section class="card stat-card rise">
        <div class="card-title">{{ 'dashboard.todaysCalories' | translate }}</div>
        @if (summary(); as s) {
          <div class="row between nowrap">
            <div>
              <span class="big-num">{{ s.totals.calories | num }}</span>
              <span class="muted small"> / {{ s.goal.daily_calories | num }} {{ 'common.kcal' | translate }}</span>
            </div>
            <div class="mini-ring" [class.over]="left() < 0">
              <svg width="64" height="64" viewBox="0 0 64 64" role="img"
                   [attr.aria-label]="'dashboard.ringLabel' | translate: { eaten: (s.totals.calories | num), goal: (s.goal.daily_calories | num) }">
                <circle cx="32" cy="32" [attr.r]="miniR" class="ring-bg" />
                <circle cx="32" cy="32" [attr.r]="miniR" class="ring-fg" [attr.stroke-dasharray]="miniDash()" transform="rotate(-90 32 32)" />
              </svg>
              <span>{{ pct() | num }}%</span>
            </div>
          </div>
          @if (spark(); as sp) {
            <svg class="sparkline" [attr.viewBox]="'0 0 ' + sparkW + ' ' + sparkH" preserveAspectRatio="none" role="img"
                 [attr.aria-label]="'dashboard.last7' | translate">
              <path [attr.d]="sp.area" class="spark-fill" />
              <path [attr.d]="sp.line" class="spark-line" />
            </svg>
            <span class="muted small">{{ 'dashboard.last7' | translate }}</span>
          }
        } @else {
          <p class="muted">{{ 'common.loading' | translate }}</p>
        }
      </section>

      <section class="card stat-card rise">
        <div class="card-title">{{ 'analytics.macros' | translate }}</div>
        <div class="row nowrap macro-wrap">
          <svg width="104" height="104" viewBox="0 0 104 104" class="donut" role="img" [attr.aria-label]="'analytics.macrosHint' | translate">
            <circle cx="52" cy="52" [attr.r]="donutR" class="ring-bg" />
            @for (a of donut(); track a.color) {
              <circle cx="52" cy="52" [attr.r]="donutR" fill="none" stroke-width="14" [style.stroke]="a.color"
                      [attr.stroke-dasharray]="a.dash" [attr.stroke-dashoffset]="a.offset" transform="rotate(-90 52 52)" />
            }
          </svg>
          <ul class="legend-list">
            @for (m of macros(); track m.key) {
              <li><i [style.background]="m.color"></i><span class="grow">{{ m.key | translate }}</span><strong>{{ m.share | num }}%</strong></li>
            }
          </ul>
        </div>
      </section>

      <!-- Water: only when the backend has the water endpoint (sprint) -->
      @if (water(); as w) {
        <section class="card stat-card rise">
          <div class="card-title">{{ 'dashboard.water' | translate }}</div>
          <div class="row between nowrap">
            <div>
              <span class="big-num">{{ w.amount_ml / 1000 | num: 1 }}</span>
              <span class="muted small"> / {{ w.goal_ml / 1000 | num: 1 }} {{ 'dashboard.litres' | translate }}</span>
            </div>
            <!-- simple glass: the blue part rises with the % -->
            <svg width="48" height="62" viewBox="0 0 48 62" class="glass" aria-hidden="true">
              <defs><clipPath id="glass-clip"><path d="M6 4h36l-4 54H10z" /></clipPath></defs>
              <rect x="0" [attr.y]="62 - 62 * waterPct() / 100" width="48" height="62" clip-path="url(#glass-clip)" class="glass-water" />
              <path d="M6 4h36l-4 54H10z" class="glass-line" />
            </svg>
          </div>
          <div class="progress water-bar"><div [style.width.%]="waterPct()"></div></div>
        </section>
      }
    </div>

    <!-- Today's meals: horizontal cards with the dish photo -->
    <div class="section-head">
      <h2>{{ 'dashboard.todayMeals' | translate }}</h2>
      <span class="muted">{{ 'dashboard.mealsCount' | translate: { n: filledCount() } }}</span>
    </div>
    <div class="meal-strip" role="list">
      @for (m of todayMeals(); track m.id) {
        <article class="card meal-card lift" role="listitem">
          <div class="photo meal-photo" [class]="tint(m.dish_detail.id)">
            <!-- the letter sits under the photo: it shows only when there is no image (or the file is missing) -->
            {{ initial(lang.localName(m.dish_detail)) }}
            @if (m.dish_detail.image) { <img [src]="m.dish_detail.image" alt="" loading="lazy" (error)="$any($event.target).style.display = 'none'" /> }
          </div>
          <div class="meal-body">
            <div class="row between nowrap">
              <span class="chip accent">{{ 'mealType.' + m.meal_type | translate }}</span>
              <span class="muted small">{{ m.eaten_at | date: 'HH:mm' }}</span>
            </div>
            <h3 class="ellipsis" [title]="lang.localName(m.dish_detail)">{{ lang.localName(m.dish_detail) }}</h3>
            <div class="muted small">
              {{ m.portion_grams | num }} {{ 'common.g' | translate }} ·
              @if (m.ai_confidence != null) { {{ 'history.ai' | translate }} {{ m.ai_confidence * 100 | num }}% }
              @else { {{ 'dashboard.manual' | translate }} }
            </div>
            <div class="num meal-kcal">{{ m.calories | num }} <span class="muted small">{{ 'common.kcal' | translate }}</span></div>
            <div class="pcf small">
              <span><i style="background: var(--saffron)"></i>{{ 'addMeal.p' | translate }} {{ m.protein | num }}</span>
              <span><i style="background: var(--mint)"></i>{{ 'addMeal.c' | translate }} {{ m.carbs | num }}</span>
              <span><i style="background: var(--rose)"></i>{{ 'addMeal.f' | translate }} {{ m.fat | num }} {{ 'common.g' | translate }}</span>
            </div>
          </div>
        </article>
      }
      <!-- Dashed card: "+ Add meal" and a chip per meal type that is still empty today.
           The chip that fits the time of day is highlighted; a chip opens Add meal with that type. -->
      <div class="add-slot" role="listitem">
        <a class="add-slot-main" routerLink="/add-meal" [queryParams]="{ type: nowType() }">
          <span class="plus" aria-hidden="true">+</span>
          {{ 'nav.addMeal' | translate }}
        </a>
        @if (missingTypes().length) {
          <div class="add-slot-chips" role="group" [attr.aria-label]="'dashboard.missingMeals' | translate">
            @for (t of missingTypes(); track t) {
              <a class="chip" [class.active]="t === nowType()" routerLink="/add-meal" [queryParams]="{ type: t }">
                {{ 'mealType.' + t | translate }}
              </a>
            }
          </div>
        }
      </div>
    </div>

    <!-- Meal planner: today's plan in one line (hidden if the plan endpoint fails) -->
    @if (todayPlan(); as p) {
      <a class="card plan-line lift rise" routerLink="/meal-plan">
        <span class="plan-line-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16v14H4zM4 10h16M8 3v5M16 3v5M8 14h3M8 17h6" /></svg>
        </span>
        <span class="plan-line-text">
          <strong>{{ 'dashboard.plannedToday' | translate }}</strong>
          <span class="muted small">
            @if (p.entries) {
              {{ 'dashboard.plannedLine' | translate: { n: p.entries, kcal: (p.calories | num) } }} ·
              {{ 'dashboard.plannedLogged' | translate: { n: p.logged, total: p.entries } }}
            } @else {
              {{ 'dashboard.nothingPlanned' | translate }}
            }
          </span>
        </span>
        <span class="plan-line-link small">{{ 'dashboard.openPlanner' | translate }} →</span>
      </a>
    }

    <div class="dash-bottom">
      <!-- Weekly chart: bars = calories per day, dashed line = daily goal -->
      <section class="card week rise">
        <div class="card-head">
          <h2>{{ 'dashboard.week' | translate }}</h2>
          <a class="small" routerLink="/analytics">{{ 'dashboard.seeAnalytics' | translate }} →</a>
        </div>
        <div class="chart-box"><canvas #weekChart></canvas></div>
      </section>

      <!-- AI coach (Gemini via Django). Calm message when it is not available. -->
      <section id="coach" class="card coach-card rise" [attr.aria-label]="'nav.coach' | translate">
        <div class="card-head">
          <h2>{{ 'nav.coach' | translate }}</h2>
          <span class="chip accent">{{ 'coach.badge' | translate }}</span>
        </div>
        <div class="coach-log" aria-live="polite" #coachLogBox>
          @for (m of coachLog(); track $index) {
            <div class="bubble" [class.me]="m.from === 'me'" [class.err]="m.error">
              {{ m.key ? (m.key | translate) : m.text }}
              @if (m.source) {
                <span class="coach-src">{{ (m.source === 'basic' ? 'coach.sourceBasic' : 'coach.sourceGemini') | translate }}</span>
              }
            </div>
          }
          @if (coachBusy()) { <div class="bubble typing" [attr.aria-label]="'common.loading' | translate"><span></span><span></span><span></span></div> }
        </div>
        <div class="chip-row">
          @for (q of quickQuestions; track q) {
            <button type="button" class="chip" [disabled]="coachBusy()" (click)="askQuick(q)">{{ q | translate }}</button>
          }
        </div>
        <form class="coach-input" (ngSubmit)="ask()">
          <label class="sr-only" for="coach-q">{{ 'coach.placeholder' | translate }}</label>
          <input id="coach-q" name="q" [(ngModel)]="coachText" maxlength="500" [placeholder]="'coach.placeholder' | translate" />
          <button class="btn icon" type="submit" [disabled]="coachBusy() || !coachText.trim()" [attr.aria-label]="'coach.send' | translate">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-2-6z" /></svg>
          </button>
        </form>
      </section>
    </div>
  `,
  styles: `
    .nowrap { flex-wrap: nowrap; }
    .ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .macro-wrap { gap: 18px; }
    .donut { flex: none; }
    .glass { flex: none; }
    .glass-water { fill: var(--water); opacity: 0.75; }
    .glass-line { fill: none; stroke: var(--water); stroke-width: 2.5; stroke-linejoin: round; }
    .water-bar { margin-top: 14px; }
    .water-bar > div { background: var(--water); }
    .meal-kcal { font-size: 20px; margin-top: 4px; }
    .dash-bottom { display: flex; flex-wrap: wrap; gap: 20px; align-items: stretch; }
    .dash-bottom .card { margin: 0; min-width: 0; }
    .week { flex: 3 1 420px; }
    .coach-card { flex: 2 1 320px; scroll-margin-top: 90px; display: flex; flex-direction: column; gap: 12px; }
    .coach-src { display: block; margin-top: 6px; font-size: 11px; font-weight: 700; letter-spacing: 0.02em; opacity: 0.65; }
    .chart-box { position: relative; height: 260px; }
    .plan-line { display: flex; align-items: center; gap: 14px; padding: 14px 20px; text-decoration: none; color: var(--text); }
    .plan-line:hover { color: var(--text); }
    .plan-line-icon { width: 44px; height: 44px; flex: none; border-radius: 14px; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent); }
    .plan-line-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .plan-line-link { flex: none; color: var(--accent); font-weight: 700; }
  `,
})
export class DashboardPage implements OnInit, OnDestroy {
  protected auth = inject(AuthService);
  protected lang = inject(LanguageService);
  private api = inject(ApiService);
  private translate = inject(TranslateService);
  private theme = inject(ThemeService);

  protected readonly initial = initial;
  protected readonly tint = tintClass;
  protected readonly miniR = MINI_R;
  protected readonly donutR = DONUT_R;
  protected readonly sparkW = SPARK_W;
  protected readonly sparkH = SPARK_H;

  summary = signal<DaySummary | null>(null);
  meals = signal<Meal[]>([]);
  water = signal<WaterDay | null>(null);
  heroImage = signal<string | null>(null);
  weekDays = signal<DayCalories[]>([]);
  /** Today in the meal planner (null = not loaded or the endpoint failed: the line stays hidden). */
  todayPlan = signal<PlanDay | null>(null);

  // AI coach chat
  readonly quickQuestions = ['coach.q1', 'coach.q2', 'coach.q3'];
  coachLog = signal<CoachMessage[]>([COACH_INTRO]);
  /** sessionStorage key: one chat per user and per day, so F5 keeps it (null until the user is known). */
  private readonly coachKey = computed(() => {
    const id = this.auth.user()?.id;
    return id ? `nutriscan.coach.${id}.${localToday()}` : null;
  });
  private coachLoadedFor: string | null = null;
  coachBusy = signal(false);
  coachText = '';

  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('weekChart');
  private coachLogBox = viewChild<ElementRef<HTMLElement>>('coachLogBox');
  private week: DayCalories[] = [];
  private chart: Chart | null = null;

  /** First name if the user filled it in, otherwise the username. */
  readonly name = computed(() => {
    const u = this.auth.user();
    return u?.first_name || u?.username || '';
  });

  readonly greetingKey = computed(() => {
    const hour = new Date().getHours();
    if (hour < 12) return 'dashboard.goodMorning';
    if (hour < 18) return 'dashboard.goodAfternoon';
    return 'dashboard.goodEvening';
  });

  /** Shown as "Monday, 7 December" in the hero (our own month names: browsers have none for Kazakh). */
  protected readonly today = new Date();

  /** kcal left today (negative = over the goal). */
  readonly left = computed(() => {
    const s = this.summary();
    return s ? s.goal.daily_calories - s.totals.calories : 0;
  });

  /** % of the daily calorie goal eaten today (the ring stops at 100, the text does not). */
  readonly pct = computed(() => {
    const s = this.summary();
    return s && s.goal.daily_calories ? (s.totals.calories / s.goal.daily_calories) * 100 : 0;
  });
  readonly miniDash = computed(() => {
    const len = (Math.min(100, this.pct()) / 100) * MINI_C;
    return `${len.toFixed(1)} ${MINI_C.toFixed(1)}`;
  });

  /**
   * Mini line of the last 7 days: SVG path for the line and for the soft area under it.
   * The top of the box = the bigger of the best day and the goal.
   */
  readonly spark = computed(() => {
    const days = this.weekDays();
    if (days.length < 2) return null;
    const max = Math.max(...days.map((d) => d.calories), days[days.length - 1].goal, 1);
    const pts = days.map((d, i) => [
      (i / (days.length - 1)) * SPARK_W,
      SPARK_H - 4 - (d.calories / max) * (SPARK_H - 8),
    ]);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    return { line, area: `${line} L${SPARK_W} ${SPARK_H} L0 ${SPARK_H} Z` };
  });

  /** Protein / carbs / fat today, with their share of today's calories from macros (1 g = 4/4/9 kcal). */
  readonly macros = computed(() => {
    const t = this.summary()?.totals ?? { protein: 0, carbs: 0, fat: 0 };
    const parts = [
      { key: 'nutrients.protein', color: 'var(--saffron)', kcal: t.protein * 4 },
      { key: 'nutrients.carbs', color: 'var(--mint)', kcal: t.carbs * 4 },
      { key: 'nutrients.fat', color: 'var(--rose)', kcal: t.fat * 9 },
    ];
    const total = parts.reduce((sum, p) => sum + p.kcal, 0);
    return parts.map((p) => ({ ...p, share: total ? (p.kcal / total) * 100 : 0 }));
  });

  /** Donut arcs: each starts where the previous ended; a small gap between them. */
  readonly donut = computed(() => {
    let start = 0;
    return this.macros().map((m) => {
      const len = (m.share / 100) * DONUT_C;
      const arc = { color: m.color, dash: `${Math.max(0, len - 2).toFixed(1)} ${DONUT_C.toFixed(1)}`, offset: (-start).toFixed(1) };
      start += len;
      return arc;
    });
  });

  readonly waterPct = computed(() => {
    const w = this.water();
    return w && w.goal_ml ? Math.min(100, (w.amount_ml / w.goal_ml) * 100) : 0;
  });

  /** Today's meals in the order they were eaten (horizontal cards). */
  readonly todayMeals = computed(() => [...this.meals()].sort((a, b) => a.eaten_at.localeCompare(b.eaten_at)));
  /** How many of the 4 meal types already have something ("2 of 4 meals"). */
  readonly filledCount = computed(() => MEAL_ORDER.filter((t) => this.meals().some((m) => m.meal_type === t)).length);
  /** Meal types with nothing logged today: one chip each on the "+ Add meal" card. */
  readonly missingTypes = computed(() => MEAL_ORDER.filter((t) => !this.meals().some((m) => m.meal_type === t)));
  /** The meal that fits the time of day (highlighted chip, default type for "+ Add meal"). */
  readonly nowType = signal(mealTypeForNow());

  constructor() {
    // Coach chat: keep the newest message visible. Runs AFTER Angular drew the change
    // (my question, the "..." bubble, the answer, a restored chat), so scrollHeight is up to date.
    afterRenderEffect(() => {
      this.coachLog();
      this.coachBusy();
      const box = this.coachLogBox()?.nativeElement;
      if (box) box.scrollTop = box.scrollHeight;
    });
    // AI coach chat in sessionStorage (per user + per day): restore it once, then save every change
    effect(() => {
      const key = this.coachKey();
      const log = this.coachLog();
      if (!key) return;
      if (this.coachLoadedFor !== key) {
        this.coachLoadedFor = key;
        this.coachLog.set(readCoachLog(key)); // runs this effect again, which then saves
        return;
      }
      try {
        sessionStorage.setItem(key, JSON.stringify(log));
      } catch {
        // storage full or blocked: the chat still works, it just won't survive F5
      }
    });
    // Redraw the chart with new labels when the user switches EN / RU / KZ
    this.translate.onLangChange.pipe(takeUntilDestroyed()).subscribe(() => this.drawChart());
    // ...and with new colours when the user switches light / dark
    effect(() => {
      this.theme.theme();
      untracked(() => this.drawChart());
    });
  }

  ngOnInit(): void {
    const today = localToday(); // local date: toISOString() would give yesterday before 05:00 in Almaty
    this.api.summary(today).subscribe((s) => this.summary.set(s));
    this.api.meals(today).subscribe((page) => this.meals.set(page.results));
    this.api.water(today).subscribe((w) => this.water.set(w)); // null -> the card stays hidden
    this.api.planSummary(today).subscribe({ next: (p) => this.todayPlan.set(p.days[0] ?? null), error: () => {} });
    this.api.weekly(7).subscribe((days) => {
      this.week = days;
      this.weekDays.set(days);
      this.drawChart();
    });
    // Hero photo: greek salad, else caesar salad, else any salad with a photo, else the placeholder
    this.api.allDishes('salad').subscribe({
      next: (dishes) => {
        const found =
          HERO_DISHES.map((label) => dishes.find((d) => d.ml_label === label && d.image)).find(Boolean) ??
          dishes.find((d) => d.image);
        this.heroImage.set(found?.image ?? null);
      },
      error: () => {}, // the placeholder stays
    });
  }

  ngOnDestroy(): void {
    this.chart?.destroy();
  }

  /** Quick question chip: ask its text in the current language. */
  askQuick(key: string): void {
    this.coachText = this.translate.instant(key);
    this.ask();
  }

  /** Sends the question to POST /api/ai/coach/. Any error (no endpoint yet, 503) = calm message. */
  ask(): void {
    const message = this.coachText.trim();
    if (!message || this.coachBusy()) return;
    this.coachText = '';
    this.coachLog.update((log) => [...log, { from: 'me', text: message }]);
    this.coachBusy.set(true);
    this.api.coach(message).subscribe({
      next: (res) => {
        this.coachLog.update((log) => [...log, { from: 'ai', text: res.answer, source: res.source ?? 'gemini' }]);
        this.coachBusy.set(false);
      },
      error: () => {
        this.coachLog.update((log) => [...log, { from: 'ai', key: 'coach.unavailable', error: true }]);
        this.coachBusy.set(false);
      },
    });
  }

  /** (Re)creates the weekly chart. Called when data arrives and when the language or theme changes. */
  private drawChart(): void {
    if (!this.week.length) return;
    const keys = ['dashboard.withinGoal', 'dashboard.aboveGoal', 'dashboard.dailyGoal', 'common.kcal', ...WEEKDAY_KEYS];
    // get() waits until the language file is loaded, so we never show raw keys
    this.translate.get(keys).subscribe((t) => {
      // Theme colours from styles.scss, read now so they match the current light/dark mode
      const accent = css('--accent');
      const warm = css('--warm');
      const muted = css('--muted');
      const grid = css('--soft');
      const font = CHART_FONT;

      const labels = this.week.map((d) => {
        const day = parseDay(d.date); // local date, no time-zone shift
        return `${t[WEEKDAY_KEYS[day.getDay()]]} ${day.getDate()}`;
      });
      // Two bar datasets so the legend explains both colors: each day has a value in only one of them
      const within = this.week.map((d) => (d.calories <= d.goal ? d.calories : null));
      const above = this.week.map((d) => (d.calories > d.goal ? d.calories : null));
      const goal = this.week[this.week.length - 1].goal; // the user's current goal (same for every day)
      const bar = { grouped: false, borderRadius: 8, borderSkipped: false, maxBarThickness: 34 };

      this.chart?.destroy(); // Chart.js cannot change everything in place, so we draw a new one
      this.chart = new Chart(this.canvas().nativeElement, {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: t['dashboard.withinGoal'], data: within, backgroundColor: accent, ...bar },
            { label: t['dashboard.aboveGoal'], data: above, backgroundColor: warm, ...bar },
            {
              // Empty line dataset: it only gives "Daily goal" its legend entry (and lets the user
              // hide it by clicking the legend). The line itself is drawn by goalLinePlugin.
              type: 'line', label: t['dashboard.dailyGoal'], data: this.week.map(() => null),
              borderColor: muted, backgroundColor: 'transparent', borderDash: [6, 4], pointRadius: 0,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false, // fill the box
          locale: NUMBER_LOCALES[this.lang.current()], // axis numbers: 2,000 (EN) / 2 000 (RU, KZ)
          color: muted, // legend text
          font,
          plugins: { legend: { labels: { color: muted, font, boxWidth: 12, boxHeight: 12, useBorderRadius: true, borderRadius: 3 } } },
          scales: {
            x: { grid: { display: false }, border: { display: false }, ticks: { color: muted, font } },
            // suggestedMax: keep the goal line visible even if every day is below the goal
            y: {
              beginAtZero: true, suggestedMax: goal * 1.1,
              grid: { color: grid }, border: { display: false }, ticks: { color: muted, font, callback: (v) => formatNumber(v, this.lang.current()) }, // 2 000 in RU/KZ in every browser
              title: { display: true, text: t['common.kcal'], color: muted, font },
            },
          },
        },
        plugins: [goalLinePlugin<'bar'>(goal, GOAL_DATASET, muted)],
      });
    });
  }
}
