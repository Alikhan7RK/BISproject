import { DatePipe } from '@angular/common';
import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Chart, Plugin, registerables } from 'chart.js';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { DayCalories, DaySummary, Meal, MealType } from '../../core/models';
import { ThemeService } from '../../core/theme.service';
import { initial, localToday, tintClass } from '../../core/ui';
import { NUMBER_LOCALES, NumPipe } from '../../shared/num.pipe';

Chart.register(...registerables); // enable all Chart.js chart types (bar, line, ...)

const GOAL_DATASET = 2; // index of the "Daily goal" dataset in the chart

// Calorie ring: circle radius and length (SVG units)
const RING_R = 84;
const RING_C = 2 * Math.PI * RING_R;

const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];

// Intl locale for each UI language (Angular itself only has the English locale registered)
const DATE_LOCALES = { en: 'en-GB', ru: 'ru-RU', kk: 'kk-KZ' };

/** Reads a CSS variable of the current theme (styles.scss), e.g. css('--accent'). */
function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Small Chart.js plugin: draws the daily goal as a dashed horizontal line across the WHOLE chart
 * area (left edge to right edge). A normal line dataset would start and end in the middle of
 * the first and last bars.
 */
function goalLinePlugin(goal: number, datasetIndex: number, color: string): Plugin<'bar'> {
  return {
    id: 'goalLine',
    afterDatasetsDraw(chart) {
      if (!chart.isDatasetVisible(datasetIndex)) return; // hidden via the legend
      const { ctx, chartArea } = chart;
      const y = chart.scales['y'].getPixelForValue(goal);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, y);
      ctx.lineTo(chartArea.right, y);
      ctx.stroke();
      ctx.restore();
    },
  };
}

// Translation keys for day names; index = Date.getDay() (0 = Sunday)
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => `dashboard.weekdays.${d}`);

/** One meal type in the "Today's plate" timeline. */
interface PlateRow {
  type: MealType;
  meals: Meal[];
  time: string | null; // eaten_at of the first meal, null = nothing eaten yet
  kcal: number;
}

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, TranslatePipe, DatePipe, NumPipe],
  template: `
    <!-- Hero: greeting, kcal left, calorie ring with macro arcs, macro bars -->
    <section class="hero rise hero-grid" [attr.aria-label]="'dashboard.today' | translate">
      <svg class="ornament sway" width="300" height="210" viewBox="0 0 100 70" aria-hidden="true">
        <path d="M50 66C50 40 34 22 20 30 8 37 12 54 25 52c9-2 8-13 1-12M50 66C50 40 66 22 80 30c12 7 8 24-5 22-9-2-8-13-1-12M50 66V40"
              fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
      </svg>

      <div class="hero-text">
        <div class="hero-muted small">{{ dateLabel() }}</div>
        <h1>{{ greetingKey() | translate: { name: name() } }}</h1>
        @if (summary(); as s) {
          <p class="hero-soft">
            @if (left() >= 0) { {{ 'dashboard.kcalLeft' | translate: { n: (left() | num) } }} }
            @else { {{ 'dashboard.kcalOver' | translate: { n: (-left() | num) } }} }
          </p>
        }
        <div class="row">
          <a class="btn saffron" routerLink="/add-meal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
            {{ 'dashboard.snapMeal' | translate }}
          </a>
        </div>
      </div>

      @if (summary(); as s) {
        <div class="ring">
          <svg width="200" height="200" viewBox="0 0 200 200" role="img"
               [attr.aria-label]="'dashboard.ringLabel' | translate: { eaten: (s.totals.calories | num), goal: (s.goal.daily_calories | num) }">
            <circle cx="100" cy="100" [attr.r]="ringR" class="ring-track" />
            @for (a of arcs(); track a.color) {
              <circle cx="100" cy="100" [attr.r]="ringR" fill="none" stroke-width="16" [style.stroke]="a.color"
                      [attr.stroke-dasharray]="a.dash" [attr.stroke-dashoffset]="a.offset" transform="rotate(-90 100 100)" />
            }
            <circle cx="100" cy="100" r="62" class="ring-inner" />
          </svg>
          <div class="ring-center">
            <span class="num ring-num">{{ s.totals.calories | num }}</span>
            <span class="hero-muted small">{{ 'dashboard.ofGoal' | translate: { goal: (s.goal.daily_calories | num) } }}</span>
          </div>
        </div>

        <div class="macros">
          @for (m of macros(); track m.key) {
            <div>
              <div class="macro-head">
                <span class="macro-name"><span class="swatch" [style.background]="m.color"></span>{{ m.key | translate }}</span>
                <span class="hero-soft">{{ m.value | num }} / {{ m.goal | num }} {{ 'common.g' | translate }}</span>
              </div>
              <div class="macro-bar"><div [style.width.%]="m.pct" [style.background]="m.color"></div></div>
            </div>
          }
        </div>
      } @else {
        <p class="hero-muted">{{ 'common.loading' | translate }}</p>
      }
    </section>

    <div class="dash-row">
      <!-- Today's plate: timeline breakfast -> lunch -> dinner -> snack -->
      <section class="card plate rise">
        <div class="card-head">
          <h2 class="title-lg">{{ 'dashboard.todaysPlate' | translate }}</h2>
          <span class="muted">{{ 'dashboard.mealsCount' | translate: { n: filledCount() } }}</span>
        </div>
        @for (row of plate(); track row.type) {
          <div class="tl-row">
            <div class="tl-time">{{ row.time ? (row.time | date: 'HH:mm') : '' }}</div>
            <div class="tl-line"><span class="tl-dot" [class.empty]="!row.meals.length"></span><span class="tl-rail"></span></div>
            <div class="tl-body">
              <div class="row between">
                <strong>{{ 'mealType.' + row.type | translate }}</strong>
                @if (row.meals.length) { <span class="muted">{{ row.kcal | num }} {{ 'common.kcal' | translate }}</span> }
              </div>
              @for (m of row.meals; track m.id) {
                <div class="tile lift">
                  @if (m.dish_detail.image) {
                    <img class="dish-initial" [src]="m.dish_detail.image" alt="" />
                  } @else {
                    <span class="dish-initial" [class]="tint(m.dish_detail.id)">{{ initial(lang.localName(m.dish_detail)) }}</span>
                  }
                  <div class="grow">
                    <div class="tile-title">{{ lang.localName(m.dish_detail) }}</div>
                    <div class="muted small">
                      {{ m.portion_grams | num }} {{ 'common.g' | translate }} ·
                      @if (m.ai_confidence != null) { {{ 'history.ai' | translate }} {{ m.ai_confidence * 100 | num }}% }
                      @else { {{ 'dashboard.manual' | translate }} }
                    </div>
                  </div>
                  <strong class="nowrap">{{ m.calories | num }} {{ 'common.kcal' | translate }}</strong>
                </div>
              } @empty {
                <a class="add-slot" routerLink="/add-meal">+ {{ 'dashboard.addMealType' | translate: { type: ('mealType.' + row.type | translate) } }}</a>
              }
            </div>
          </div>
        }
      </section>

      <!-- Weekly chart: bars = calories per day, dashed line = daily goal -->
      <section class="card week rise">
        <h2>{{ 'dashboard.week' | translate }}</h2>
        <div class="chart-box">
          <canvas #weekChart></canvas>
        </div>
      </section>
    </div>
  `,
  styles: `
    .hero-grid { display: flex; flex-wrap: wrap; gap: 28px; align-items: center; }
    .hero-text { flex: 1 1 280px; display: flex; flex-direction: column; gap: 12px; position: relative; }
    .hero-text p { margin: 0; line-height: 1.5; max-width: 360px; }
    .ornament { color: var(--hero-muted); }
    .ring { position: relative; width: 200px; height: 200px; flex: none; }
    .ring-track { fill: none; stroke: rgba(255, 255, 255, 0.1); stroke-width: 16; }
    .ring-inner { fill: rgba(255, 255, 255, 0.06); }
    .ring-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; }
    .ring-num { font-size: 38px; line-height: 1; }
    .macros { flex: 1 1 200px; display: flex; flex-direction: column; gap: 14px; position: relative; }
    .macro-head { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; }
    .macro-name { display: flex; align-items: center; gap: 8px; font-weight: 600; }
    .swatch { width: 10px; height: 10px; border-radius: 3px; }
    .macro-bar { height: 6px; border-radius: 3px; background: rgba(255, 255, 255, 0.12); overflow: hidden; }
    .macro-bar > div { height: 100%; }

    .dash-row { display: flex; flex-wrap: wrap; gap: 18px; align-items: flex-start; }
    .plate { flex: 3 1 420px; min-width: 0; margin: 0; }
    .week { flex: 2 1 300px; min-width: 0; margin: 0; }
    .title-lg { font-size: 22px; font-weight: 800; }
    .chart-box { position: relative; height: 260px; }

    .tl-row { display: flex; gap: 14px; }
    .tl-time { width: 44px; flex: none; padding-top: 12px; font-size: 12px; font-weight: 600; color: var(--muted); }
    .tl-line { display: flex; flex-direction: column; align-items: center; flex: none; }
    .tl-dot { width: 12px; height: 12px; border-radius: 50%; margin-top: 14px; background: var(--accent); }
    .tl-dot.empty { background: var(--card); border: 2px solid var(--border); }
    .tl-rail { flex: 1; width: 2px; background: var(--soft); }
    .tl-row:last-child .tl-rail { background: transparent; }
    .tl-body { flex: 1; min-width: 0; padding: 8px 0 16px; display: flex; flex-direction: column; gap: 8px; }
    .tile + .tile { margin-top: 0; }
    .nowrap { white-space: nowrap; }
    .add-slot { display: flex; align-items: center; justify-content: center; min-height: 52px; border: 2px dashed var(--border); border-radius: 16px; color: var(--muted); text-decoration: none; font-weight: 600; }
    .add-slot:hover { color: var(--accent); border-color: var(--accent); }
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

  /** Today's meals grouped by meal type, in the order of the day. */
  readonly plate = computed<PlateRow[]>(() =>
    MEAL_ORDER.map((type) => {
      const meals = this.meals()
        .filter((m) => m.meal_type === type)
        .sort((a, b) => a.eaten_at.localeCompare(b.eaten_at));
      return { type, meals, time: meals[0]?.eaten_at ?? null, kcal: meals.reduce((sum, m) => sum + m.calories, 0) };
    }),
  );
  readonly filledCount = computed(() => this.plate().filter((r) => r.meals.length).length);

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
      const font = { family: 'Inter, system-ui, sans-serif', size: 12 };

      const labels = this.week.map((d) => {
        const [y, m, day] = d.date.split('-').map(Number);
        const weekday = new Date(y, m - 1, day).getDay(); // local date, no time-zone shift
        return `${t[WEEKDAY_KEYS[weekday]]} ${day}`;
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
        plugins: [goalLinePlugin(goal, GOAL_DATASET, muted)],
      });
    });
  }
}
