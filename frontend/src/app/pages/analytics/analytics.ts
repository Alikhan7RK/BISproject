import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Chart } from 'chart.js';
import { forkJoin } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { Dish, Meal } from '../../core/models';
import { ThemeService } from '../../core/theme.service';
import { dayString, initial, localDay, periodStart, tintClass } from '../../core/ui';
import { CHART_FONT, WEEKDAY_KEYS, css, goalLinePlugin, parseDay, withAlpha } from '../../shared/chart';
import { formatDate } from '../../shared/date.pipe';
import { NUMBER_LOCALES, NumPipe, formatNumber } from '../../shared/num.pipe';

type Period = 'w1' | 'm1' | 'm3';
const PERIOD_DAYS: Record<Period, number> = { w1: 7, m1: 30, m3: 90 };

const GOAL_DATASET = 2; // index of the legend-only "Daily goal" dataset in the trend chart
const TOP_FOODS = 5; // how many most-logged dishes to show

// "Your progress" ring (SVG units)
const PROGRESS_R = 58;
const PROGRESS_C = 2 * Math.PI * PROGRESS_R;

/** One day of the period, added up from the meals list. */
interface DayTotals {
  date: string; // YYYY-MM-DD
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

/**
 * Analytics for the last week / month / 3 months. All numbers come from my meals
 * (GET /api/meals/, read page by page with ApiService.mealsSince) and my goal (GET /api/goal/):
 * the weekly endpoint only allows 31 days and has no protein.
 */
@Component({
  selector: 'app-analytics',
  imports: [RouterLink, TranslatePipe, NumPipe],
  template: `
    <div class="page-head">
      <h1>{{ 'analytics.title' | translate }}</h1>
      <div class="segmented period" role="group" [attr.aria-label]="'analytics.period' | translate">
        @for (p of periods; track p) {
          <button type="button" [class.active]="period() === p" [attr.aria-pressed]="period() === p" (click)="setPeriod(p)">
            {{ 'analytics.' + p | translate }}
          </button>
        }
      </div>
    </div>

    <div class="an-grid">
      <div class="an-main">
        <!-- Nutrition trend: calories + protein lines, dashed goal line -->
        <section class="card rise">
          <div class="card-head wrap">
            <div>
              <h2>{{ 'analytics.trend' | translate }}</h2>
              <span class="muted small">{{ 'analytics.avgKcal' | translate }}:</span>
              <strong> {{ average() | num }} {{ 'common.kcal' | translate }}</strong>
            </div>
          </div>
          <div class="chart-box"><canvas #lineChart></canvas></div>
          @if (loaded() && !loggedDays()) { <p class="muted center">{{ 'analytics.noData' | translate }}</p> }
        </section>

        <!-- Top foods: the most logged dishes with their photos -->
        <section class="card rise">
          <h2>{{ 'analytics.topFoods' | translate }}</h2>
          <div class="photo-row">
            @for (f of topFoods(); track f.dish.id) {
              <div class="food">
                <div class="photo food-photo" [class]="tint(f.dish.id)" [title]="lang.localName(f.dish)">
                  {{ initial(lang.localName(f.dish)) }}
                  @if (f.dish.image) { <img [src]="f.dish.image" alt="" loading="lazy" (error)="$any($event.target).style.display = 'none'" /> }
                </div>
                <span class="food-name">{{ lang.localName(f.dish) }}</span>
                <span class="muted small">{{ 'analytics.times' | translate: { n: f.count } }}</span>
              </div>
            } @empty {
              @if (loaded()) { <p class="muted">{{ 'analytics.noData' | translate }}</p> }
            }
          </div>
        </section>
      </div>

      <div class="an-side">
        <!-- Your progress: % of logged days within the calorie goal -->
        <section class="card rise progress-card">
          <h2>{{ 'analytics.progress' | translate }}</h2>
          <div class="big-ring">
            <svg width="150" height="150" viewBox="0 0 150 150" role="img"
                 [attr.aria-label]="'analytics.daysOnGoal' | translate: { n: daysOnGoal(), total: loggedDays() }">
              <circle cx="75" cy="75" [attr.r]="progressR" class="ring-bg" />
              <circle cx="75" cy="75" [attr.r]="progressR" class="ring-fg" [attr.stroke-dasharray]="progressDash()" transform="rotate(-90 75 75)" />
            </svg>
            <div class="big-ring-center"><span class="big-num">{{ progress() | num }}%</span><span class="muted small">{{ 'analytics.goalAchieved' | translate }}</span></div>
          </div>
          <div class="row trophy">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M9 20h6" /></svg>
            <span>{{ 'analytics.daysOnGoal' | translate: { n: daysOnGoal(), total: loggedDays() } }}</span>
          </div>
        </section>

        <!-- Macros: share of calories from protein / carbs / fat -->
        <section class="card rise">
          <h2>{{ 'analytics.macros' | translate }}</h2>
          <div class="row nowrap macro-wrap">
            <div class="donut-box"><canvas #donutChart></canvas></div>
            <ul class="legend-list">
              @for (m of macroRows(); track m.key) {
                <li><i [style.background]="m.color"></i><span class="grow">{{ m.key | translate }}</span><strong>{{ m.pct | num }}%</strong></li>
              }
            </ul>
          </div>
        </section>

        <!-- Green AI insights card -> the coach on the dashboard -->
        <a class="insight-card lift rise" routerLink="/dashboard" fragment="coach">
          <svg class="leaf" width="70" height="70" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19C5 10 11 5 20 4c-1 9-6 15-15 15zM5 19l8-8" /></svg>
          <strong>{{ 'analytics.insightsTitle' | translate }}</strong>
          <span>{{ 'analytics.insightsText' | translate }}</span>
          <span class="btn sm insight-btn">{{ 'coach.ask' | translate }} →</span>
        </a>
      </div>
    </div>
  `,
  styles: `
    .period { min-width: 200px; }
    .an-grid { display: flex; flex-wrap: wrap; gap: 20px; align-items: flex-start; }
    .an-main { flex: 3 1 460px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
    .an-side { flex: 1 1 280px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
    .an-grid .card { margin: 0; }
    .wrap { flex-wrap: wrap; }
    .chart-box { position: relative; height: 300px; }
    .center { text-align: center; }
    .food { width: 104px; display: flex; flex-direction: column; gap: 4px; }
    .food-photo { width: 104px; height: 88px; font-size: 28px; }
    .food-name { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .progress-card { text-align: center; }
    .big-ring { position: relative; width: 150px; height: 150px; margin: 4px auto 12px; }
    .big-ring .ring-bg { stroke-width: 12; }
    .big-ring .ring-fg { fill: none; stroke: var(--accent); stroke-width: 12; stroke-linecap: round; }
    .big-ring-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
    .trophy { justify-content: center; gap: 8px; color: var(--muted); font-weight: 600; }
    .trophy svg { color: var(--saffron); flex: none; }
    .nowrap { flex-wrap: nowrap; }
    .macro-wrap { gap: 16px; }
    .donut-box { position: relative; width: 120px; height: 120px; flex: none; }
  `,
})
export class AnalyticsPage implements OnInit, OnDestroy {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);
  private translate = inject(TranslateService);
  private theme = inject(ThemeService);

  protected readonly initial = initial;
  protected readonly tint = tintClass;
  protected readonly progressR = PROGRESS_R;

  readonly periods: Period[] = ['w1', 'm1', 'm3'];
  readonly period = signal<Period>('w1');
  readonly meals = signal<Meal[]>([]);
  readonly goal = signal(0); // daily calorie goal
  readonly loaded = signal(false);

  private lineCanvas = viewChild.required<ElementRef<HTMLCanvasElement>>('lineChart');
  private donutCanvas = viewChild.required<ElementRef<HTMLCanvasElement>>('donutChart');
  private lineChart: Chart<'line', (number | null)[]> | null = null;
  private donutChart: Chart | null = null;
  private request = 0; // ignore late answers after the user switched the period again

  /** Every day of the period (oldest first) with the totals of that day's meals. */
  readonly days = computed<DayTotals[]>(() => {
    const n = PERIOD_DAYS[this.period()];
    const byDay = new Map<string, DayTotals>();
    const start = parseDay(periodStart(n));
    for (let i = 0; i < n; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const date = dayString(d);
      byDay.set(date, { date, calories: 0, protein: 0, carbs: 0, fat: 0 });
    }
    for (const m of this.meals()) {
      const day = byDay.get(localDay(m.eaten_at));
      if (!day) continue; // outside the period
      day.calories += m.calories;
      day.protein += m.protein;
      day.carbs += m.carbs;
      day.fat += m.fat;
    }
    return [...byDay.values()];
  });

  /** Days with at least one meal: empty days would pull the average down to nonsense. */
  readonly logged = computed(() => this.days().filter((d) => d.calories > 0));
  readonly loggedDays = computed(() => this.logged().length);
  readonly average = computed(() => {
    const l = this.logged();
    return l.length ? l.reduce((sum, d) => sum + d.calories, 0) / l.length : 0;
  });
  readonly daysOnGoal = computed(() => this.logged().filter((d) => d.calories <= this.goal()).length);
  /** "Your progress": % of logged days that stayed within the calorie goal. */
  readonly progress = computed(() => (this.loggedDays() ? (this.daysOnGoal() / this.loggedDays()) * 100 : 0));
  readonly progressDash = computed(() => `${((this.progress() / 100) * PROGRESS_C).toFixed(1)} ${PROGRESS_C.toFixed(1)}`);

  /** Share of calories from macros over the whole period (1 g protein/carbs = 4 kcal, fat = 9). */
  readonly macroRows = computed(() => {
    const t = this.logged().reduce(
      (acc, d) => ({ protein: acc.protein + d.protein, carbs: acc.carbs + d.carbs, fat: acc.fat + d.fat }),
      { protein: 0, carbs: 0, fat: 0 },
    );
    const kcal = { protein: t.protein * 4, carbs: t.carbs * 4, fat: t.fat * 9 };
    const total = kcal.protein + kcal.carbs + kcal.fat;
    const pct = (v: number) => (total ? (v * 100) / total : 0);
    return [
      { key: 'nutrients.protein', color: 'var(--saffron)', pct: pct(kcal.protein) },
      { key: 'nutrients.carbs', color: 'var(--mint)', pct: pct(kcal.carbs) },
      { key: 'nutrients.fat', color: 'var(--rose)', pct: pct(kcal.fat) },
    ];
  });

  /** The most logged dishes in the period (ties: the one eaten most recently first). */
  readonly topFoods = computed(() => {
    const counts = new Map<number, { dish: Dish; count: number }>();
    for (const m of this.meals()) {
      const entry = counts.get(m.dish) ?? { dish: m.dish_detail, count: 0 };
      entry.count++;
      counts.set(m.dish, entry);
    }
    return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, TOP_FOODS);
  });

  constructor() {
    // Redraw with new labels on EN / RU / KZ, and with new colours on light / dark
    this.translate.onLangChange.pipe(takeUntilDestroyed()).subscribe(() => this.draw());
    effect(() => {
      this.theme.theme();
      untracked(() => this.draw());
    });
  }

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.lineChart?.destroy();
    this.donutChart?.destroy();
  }

  setPeriod(p: Period): void {
    if (p === this.period()) return;
    this.period.set(p);
    this.load();
  }

  private load(): void {
    const id = ++this.request;
    this.loaded.set(false);
    forkJoin([this.api.mealsSince(periodStart(PERIOD_DAYS[this.period()])), this.api.goal()]).subscribe({
      next: ([meals, goal]) => {
        if (id !== this.request) return; // the user switched the period meanwhile
        this.meals.set(meals);
        this.goal.set(goal.daily_calories);
        this.loaded.set(true);
        this.draw();
      },
      error: () => this.loaded.set(true),
    });
  }

  /** (Re)creates both charts with the current data, language and theme colours. */
  private draw(): void {
    if (!this.loaded()) return;
    const days = this.days();
    const keys = ['dashboard.dailyGoal', 'analytics.caloriesKcal', 'analytics.proteinG', 'nutrients.protein', 'nutrients.carbs', 'nutrients.fat', ...WEEKDAY_KEYS];
    // get() waits until the language file is loaded, so we never show raw keys
    this.translate.get(keys).subscribe((t) => {
      const accent = css('--accent');
      const protein = css('--saffron');
      const muted = css('--muted');
      const grid = css('--soft');
      const card = css('--card');
      const goal = this.goal();
      const week = this.period() === 'w1';

      // 1W: "Mon 7"; 1M / 3M: "7 Dec" (Chart.js skips labels that do not fit)
      const labels = days.map((d) => {
        const day = parseDay(d.date);
        return week ? `${t[WEEKDAY_KEYS[day.getDay()]]} ${day.getDate()}` : formatDate(this.translate, day, 'short');
      });

      this.lineChart?.destroy(); // Chart.js cannot change everything in place, so we draw a new one
      this.lineChart = new Chart<'line', (number | null)[]>(this.lineCanvas().nativeElement, {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: t['analytics.caloriesKcal'],
              data: days.map((d) => Math.round(d.calories)),
              yAxisID: 'y',
              borderColor: accent,
              borderWidth: 3,
              tension: 0.4, // smooth curve
              fill: 'origin',
              // soft green fill that fades out towards the bottom
              backgroundColor: (ctx) => {
                const area = ctx.chart.chartArea;
                if (!area) return withAlpha(accent, 0.15);
                const g = ctx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
                g.addColorStop(0, withAlpha(accent, 0.26));
                g.addColorStop(1, withAlpha(accent, 0.02));
                return g;
              },
              pointRadius: week ? 4 : 0,
              pointHoverRadius: 6,
              pointBackgroundColor: card,
              pointBorderColor: accent,
              pointBorderWidth: 2,
            },
            {
              label: t['analytics.proteinG'],
              data: days.map((d) => Math.round(d.protein)),
              yAxisID: 'y1', // grams: own scale on the right
              borderColor: protein,
              borderWidth: 2.5,
              tension: 0.4,
              pointRadius: week ? 3 : 0,
              pointBackgroundColor: card,
              pointBorderColor: protein,
            },
            {
              // Legend-only dataset: the dashed line itself is drawn by goalLinePlugin
              label: t['dashboard.dailyGoal'], data: days.map(() => null),
              borderColor: muted, backgroundColor: 'transparent', borderDash: [6, 4], pointRadius: 0,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          locale: NUMBER_LOCALES[this.lang.current()],
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { align: 'end', labels: { color: muted, font: CHART_FONT, boxWidth: 8, boxHeight: 8, usePointStyle: true, pointStyle: 'circle' } },
          },
          scales: {
            x: { grid: { display: false }, border: { display: false }, ticks: { color: muted, font: CHART_FONT, maxRotation: 0, autoSkipPadding: 12 } },
            y: {
              beginAtZero: true, suggestedMax: goal * 1.1,
              grid: { color: grid }, border: { display: false }, ticks: { color: muted, font: CHART_FONT, callback: (v) => formatNumber(v, this.lang.current()) },
            },
            y1: {
              position: 'right', beginAtZero: true,
              grid: { display: false }, border: { display: false }, ticks: { color: muted, font: CHART_FONT, callback: (v) => formatNumber(v, this.lang.current()) },
            },
          },
        },
        plugins: [goalLinePlugin<'line'>(goal, GOAL_DATASET, muted)],
      });

      const rows = this.macroRows();
      const hasMacros = rows.some((r) => r.pct > 0);
      this.donutChart?.destroy();
      this.donutChart = new Chart(this.donutCanvas().nativeElement, {
        type: 'doughnut',
        data: {
          labels: [t['nutrients.protein'], t['nutrients.carbs'], t['nutrients.fat']],
          datasets: [{
            // no meals yet: one grey ring instead of an empty canvas
            data: hasMacros ? rows.map((r) => Math.round(r.pct)) : [1],
            backgroundColor: hasMacros ? [css('--saffron'), css('--mint'), css('--rose')] : [grid],
            borderColor: card, // gaps between the slices in the card colour
            borderWidth: 3,
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '70%',
          plugins: {
            legend: { display: false }, // our own legend next to the donut
            tooltip: { enabled: hasMacros, callbacks: { label: (item) => ` ${item.label}: ${item.parsed}%` } },
          },
        },
      });
    });
  }
}
