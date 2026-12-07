import { DatePipe } from '@angular/common';
import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Chart } from 'chart.js';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { DayCalories, DaySummary, Meal, MealType } from '../../core/models';
import { ThemeService } from '../../core/theme.service';
import { initial, localToday, tintClass } from '../../core/ui';
import { CHART_FONT, WEEKDAY_KEYS, css, goalLinePlugin, parseDay } from '../../shared/chart';
import { NUMBER_LOCALES, NumPipe } from '../../shared/num.pipe';

const GOAL_DATASET = 2; // index of the "Daily goal" dataset in the chart

// Calorie ring: circle radius and length (SVG units)
const RING_R = 84;
const RING_C = 2 * Math.PI * RING_R;

const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];

// Intl locale for each UI language (Angular itself only has the English locale registered)
const DATE_LOCALES = { en: 'en-GB', ru: 'ru-RU', kk: 'kk-KZ' };

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, TranslatePipe, DatePipe, NumPipe],
  template: `
    <!-- Greeting + the main action -->
    <div class="page-head rise">
      <div class="head-text">
        <span class="muted">{{ dateLabel() }}</span>
        <h1>{{ greetingKey() | translate: { name: name() } }}</h1>
      </div>
      <a class="btn saffron pill" routerLink="/add-meal">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
        {{ 'dashboard.snapMeal' | translate }}
      </a>
    </div>

    <div class="top-row">
      <!-- White calorie card: ring with kcal in the middle, macros on the right -->
      <section class="card cal-card rise" [attr.aria-label]="'dashboard.calories' | translate">
        <div class="card-head">
          <h2>{{ 'dashboard.calories' | translate }}</h2>
          <span class="chip accent">{{ 'dashboard.today' | translate }}</span>
        </div>
        @if (summary(); as s) {
          <div class="cal-body">
            <div class="ring">
              <svg width="200" height="200" viewBox="0 0 200 200" role="img"
                   [attr.aria-label]="'dashboard.ringLabel' | translate: { eaten: (s.totals.calories | num), goal: (s.goal.daily_calories | num) }">
                <circle cx="100" cy="100" [attr.r]="ringR" class="ring-track" />
                @for (a of arcs(); track a.color) {
                  <circle cx="100" cy="100" [attr.r]="ringR" fill="none" stroke-width="16" [style.stroke]="a.color"
                          [attr.stroke-dasharray]="a.dash" [attr.stroke-dashoffset]="a.offset" transform="rotate(-90 100 100)" />
                }
              </svg>
              <div class="ring-center">
                <span class="num ring-num">{{ s.totals.calories | num }}</span>
                <span class="muted small">{{ 'dashboard.ofGoal' | translate: { goal: (s.goal.daily_calories | num) } }}</span>
              </div>
            </div>

            <ul class="macros">
              @for (m of macros(); track m.key) {
                <li>
                  <div class="macro-head">
                    <span class="macro-name"><span class="swatch" [style.background]="m.color"></span>{{ m.key | translate }}</span>
                    <span class="muted">{{ m.value | num }} / {{ m.goal | num }} {{ 'common.g' | translate }}</span>
                  </div>
                  <div class="macro-bar"><div [style.width.%]="m.pct" [style.background]="m.color"></div></div>
                </li>
              }
            </ul>
          </div>
        } @else {
          <p class="muted">{{ 'common.loading' | translate }}</p>
        }
      </section>

      <div class="side-col">
        <!-- Small status card: on track / over the goal -->
        @if (summary()) {
          <section class="card status rise" [class.over]="left() < 0" role="status">
            <span class="status-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                @if (left() >= 0) { <path d="M5 12.5l4.5 4.5L19 7.5" /> } @else { <path d="M12 5v9M12 18.5v.5" /> }
              </svg>
            </span>
            <div>
              <h3>{{ (left() >= 0 ? 'dashboard.onTrack' : 'dashboard.overGoal') | translate }}</h3>
              <p class="muted">
                @if (left() >= 0) { {{ 'dashboard.kcalLeft' | translate: { n: (left() | num) } }} }
                @else { {{ 'dashboard.kcalOver' | translate: { n: (-left() | num) } }} }
              </p>
            </div>
          </section>
        }

        <!-- Promo card: the AI feature, links to Add meal -->
        <a class="card promo lift rise" routerLink="/add-meal">
          <div class="promo-text">
            <h3>{{ 'dashboard.promoTitle' | translate }}</h3>
            <p>{{ 'dashboard.promoText' | translate }}</p>
          </div>
          <span class="promo-icon" aria-hidden="true">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" /><circle cx="12" cy="12" r="3.5" /></svg>
          </span>
          <span class="arrow-btn promo-arrow" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </span>
        </a>
      </div>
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
            @if (m.dish_detail.image) { <img [src]="m.dish_detail.image" alt="" loading="lazy" /> }
            @else { {{ initial(lang.localName(m.dish_detail)) }} }
          </div>
          <div class="meal-body">
            <div class="row between meal-meta">
              <span class="chip accent">{{ 'mealType.' + m.meal_type | translate }}</span>
              <span class="muted small">{{ m.eaten_at | date: 'HH:mm' }}</span>
            </div>
            <h3 class="meal-name" [title]="lang.localName(m.dish_detail)">{{ lang.localName(m.dish_detail) }}</h3>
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
      <!-- Dashed slot: adds the next meal of the day that is still empty -->
      <a class="add-slot" routerLink="/add-meal" role="listitem">
        <span class="plus" aria-hidden="true">+</span>
        @if (nextMealType(); as t) { {{ 'dashboard.addMealType' | translate: { type: ('mealType.' + t | translate) } }} }
        @else { {{ 'nav.addMeal' | translate }} }
      </a>
    </div>

    <!-- Weekly chart: bars = calories per day, dashed line = daily goal -->
    <section class="card week rise">
      <div class="card-head">
        <h2>{{ 'dashboard.week' | translate }}</h2>
        <a class="small" routerLink="/analytics">{{ 'dashboard.seeAnalytics' | translate }} →</a>
      </div>
      <div class="chart-box">
        <canvas #weekChart></canvas>
      </div>
    </section>
  `,
  styles: `
    .head-text { display: flex; flex-direction: column; align-items: flex-start !important; gap: 4px !important; }
    .top-row { display: flex; flex-wrap: wrap; gap: 20px; margin-bottom: 8px; }
    .top-row .card { margin: 0; }
    .cal-card { flex: 3 1 440px; min-width: 0; }
    .side-col { flex: 2 1 260px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }

    .cal-body { display: flex; flex-wrap: wrap; align-items: center; gap: 28px; }
    .ring { position: relative; width: 200px; height: 200px; flex: none; margin-inline: auto; }
    .ring-track { fill: none; stroke: var(--soft); stroke-width: 16; }
    .ring-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; }
    .ring-num { font-size: 40px; line-height: 1; }
    .macros { flex: 1 1 200px; list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 16px; }
    .macro-head { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; margin-bottom: 6px; }
    .macro-name { display: flex; align-items: center; gap: 8px; font-weight: 600; }
    .swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; }
    .macro-bar { height: 8px; border-radius: 4px; background: var(--soft); overflow: hidden; }
    .macro-bar > div { height: 100%; border-radius: 4px; }

    .status { display: flex; gap: 14px; align-items: center; }
    .status p { margin: 2px 0 0; }
    .status-icon { width: 44px; height: 44px; flex: none; border-radius: 50%; display: grid; place-items: center; background: var(--sel); color: var(--accent); }
    .status.over .status-icon { background: var(--warn-bg); color: var(--warm-text); }

    .promo { position: relative; flex: 1; display: flex; gap: 14px; align-items: flex-start; background: var(--coach); color: var(--text); text-decoration: none; min-height: 150px; }
    .promo:hover { color: var(--text); }
    .promo-text { flex: 1; min-width: 0; padding-bottom: 36px; }
    .promo-text h3 { font-size: 18px; font-weight: 800; }
    .promo-text p { margin: 6px 0 0; color: var(--muted); }
    .promo-icon { width: 60px; height: 60px; flex: none; border-radius: 18px; display: grid; place-items: center; background: var(--card); color: var(--accent); }
    .promo-arrow { position: absolute; left: 24px; bottom: 20px; background: var(--accent); color: var(--on-accent); }

    .meal-strip { display: flex; gap: 16px; overflow-x: auto; scroll-snap-type: x proximity; padding: 4px 4px 22px; margin: 0 -4px 4px; }
    .meal-card { flex: 0 0 220px; margin: 0; padding: 10px 10px 14px; scroll-snap-align: start; display: flex; flex-direction: column; gap: 10px; }
    .meal-photo { aspect-ratio: 4 / 3; }
    .meal-body { padding: 0 6px; display: flex; flex-direction: column; gap: 4px; }
    .meal-meta { margin-bottom: 4px; flex-wrap: nowrap; }
    .meal-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meal-kcal { font-size: 20px; margin-top: 4px; }
    .add-slot { flex: 0 0 180px; min-height: 200px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 16px;
      text-align: center; border: 2px dashed var(--border); border-radius: 24px; color: var(--muted); text-decoration: none; font-weight: 600; }
    .add-slot:hover { color: var(--accent); border-color: var(--accent); }
    .plus { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--card); font-size: 24px; line-height: 1; }

    .chart-box { position: relative; height: 260px; }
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
  protected readonly ringR = RING_R;

  summary = signal<DaySummary | null>(null);
  meals = signal<Meal[]>([]);

  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('weekChart');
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

  /** "Monday, 7 December" in the selected language (re-computed when the language changes). */
  readonly dateLabel = computed(() => {
    const text = new Intl.DateTimeFormat(DATE_LOCALES[this.lang.current()], {
      weekday: 'long', day: 'numeric', month: 'long',
    }).format(new Date());
    return text.charAt(0).toUpperCase() + text.slice(1); // RU/KZ weekdays start lower-case
  });

  /** kcal left today (negative = over the goal). */
  readonly left = computed(() => {
    const s = this.summary();
    return s ? s.goal.daily_calories - s.totals.calories : 0;
  });

  /**
   * Three arcs on the ring: protein, carbs, fat as a share of the daily calorie goal
   * (1 g protein/carbs = 4 kcal, 1 g fat = 9 kcal). Each arc starts where the previous ended.
   */
  readonly arcs = computed(() => {
    const s = this.summary();
    if (!s || !s.goal.daily_calories) return [];
    const parts = [
      { color: 'var(--saffron)', kcal: s.totals.protein * 4 },
      { color: 'var(--mint)', kcal: s.totals.carbs * 4 },
      { color: 'var(--rose)', kcal: s.totals.fat * 9 },
    ];
    const total = parts.reduce((sum, p) => sum + p.kcal, 0);
    // If the user ate more than the goal, shrink the arcs so together they make one full circle
    const scale = Math.min(1, s.goal.daily_calories / (total || 1));
    let start = 0;
    return parts.map((p) => {
      const len = (p.kcal * scale / s.goal.daily_calories) * RING_C;
      const arc = { color: p.color, dash: `${Math.max(0, len - 3).toFixed(1)} ${RING_C.toFixed(1)}`, offset: (-start).toFixed(1) };
      start += len;
      return arc;
    });
  });

  readonly macros = computed(() => {
    const s = this.summary();
    if (!s) return [];
    const mk = (key: string, value: number, goal: number, color: string) => ({
      key, value, goal, color, pct: goal ? Math.min(100, (value / goal) * 100) : 0,
    });
    return [
      mk('nutrients.protein', s.totals.protein, s.goal.daily_protein, 'var(--saffron)'),
      mk('nutrients.carbs', s.totals.carbs, s.goal.daily_carbs, 'var(--mint)'),
      mk('nutrients.fat', s.totals.fat, s.goal.daily_fat, 'var(--rose)'),
    ];
  });

  /** Today's meals in the order they were eaten (horizontal cards). */
  readonly todayMeals = computed(() => [...this.meals()].sort((a, b) => a.eaten_at.localeCompare(b.eaten_at)));
  /** How many of the 4 meal types already have something ("2 of 4 meals"). */
  readonly filledCount = computed(() => MEAL_ORDER.filter((t) => this.meals().some((m) => m.meal_type === t)).length);
  /** The first meal of the day that is still empty, for the "+ Add dinner" slot (null = all filled). */
  readonly nextMealType = computed(() => MEAL_ORDER.find((t) => !this.meals().some((m) => m.meal_type === t)) ?? null);

  constructor() {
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
    this.api.weekly(7).subscribe((days) => {
      this.week = days;
      this.drawChart();
    });
  }

  ngOnDestroy(): void {
    this.chart?.destroy();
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
              grid: { color: grid }, border: { display: false }, ticks: { color: muted, font },
              title: { display: true, text: t['common.kcal'], color: muted, font },
            },
          },
        },
        plugins: [goalLinePlugin<'bar'>(goal, GOAL_DATASET, muted)],
      });
    });
  }
}
