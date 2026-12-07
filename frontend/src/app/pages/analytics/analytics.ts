import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Chart } from 'chart.js';
import { forkJoin, of } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { DayCalories, DaySummary } from '../../core/models';
import { ThemeService } from '../../core/theme.service';
import { CHART_FONT, WEEKDAY_KEYS, css, goalLinePlugin, parseDay, withAlpha } from '../../shared/chart';
import { NUMBER_LOCALES, NumPipe } from '../../shared/num.pipe';

type Period = 'week' | 'month';
const PERIOD_DAYS: Record<Period, number> = { week: 7, month: 30 }; // the API allows up to 31 days

const GOAL_DATASET = 1; // index of the legend-only "Daily goal" dataset in the line chart

/** Macro totals for the period, in grams. */
interface MacroTotals {
  protein: number;
  carbs: number;
  fat: number;
}

/**
 * Analytics: calories per day for the last week or month (line chart) and the macro split
 * (donut). Data: GET /api/meals/weekly/?days=7|30 for calories, then GET /api/meals/summary/?date=
 * for each day that has meals, to add up protein / carbs / fat.
 */
@Component({
  selector: 'app-analytics',
  imports: [TranslatePipe, NumPipe],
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
      <!-- Calories: average + smooth line chart with a dashed goal line -->
      <section class="card rise line-card">
        <div class="card-head">
          <div>
            <span class="muted">{{ 'analytics.avgKcal' | translate }}</span>
            <div class="big"><span class="num">{{ average() | num }}</span> <span class="muted">{{ 'common.kcal' | translate }} / {{ 'profile.day' | translate }}</span></div>
          </div>
          <span class="chip" [class.accent]="daysOnGoal() > 0">{{ 'analytics.daysOnGoal' | translate: { n: daysOnGoal(), total: loggedDays() } }}</span>
        </div>
        <div class="chart-box"><canvas #lineChart></canvas></div>
        @if (loaded() && !loggedDays()) { <p class="muted center">{{ 'analytics.noData' | translate }}</p> }
      </section>

      <!-- Macros: share of calories from protein / carbs / fat -->
      <section class="card rise donut-card">
        <h2>{{ 'analytics.macros' | translate }}</h2>
        <p class="muted small">{{ 'analytics.macrosHint' | translate }}</p>
        <div class="donut-box">
          <canvas #donutChart></canvas>
          @if (macroKcal() > 0) {
            <div class="donut-center"><span class="num">{{ macroKcal() / loggedDays() | num }}</span><span class="muted small">{{ 'analytics.kcalPerDay' | translate }}</span></div>
          }
        </div>
        <ul class="legend">
          @for (m of macroRows(); track m.key) {
            <li>
              <span class="swatch" [style.background]="m.color"></span>
              <span class="grow">{{ m.key | translate }}</span>
              <span class="muted">{{ m.grams | num }} {{ 'common.g' | translate }}/{{ 'profile.day' | translate }}</span>
              <strong>{{ m.pct | num }}%</strong>
            </li>
          }
        </ul>
        @if (loaded() && !macroKcal()) { <p class="muted center">{{ 'analytics.noData' | translate }}</p> }
      </section>
    </div>
  `,
  styles: `
    .period { min-width: 220px; }
    .an-grid { display: flex; flex-wrap: wrap; gap: 20px; align-items: stretch; }
    .an-grid .card { margin: 0; min-width: 0; }
    .line-card { flex: 3 1 460px; }
    .donut-card { flex: 2 1 280px; }
    .card-head { align-items: flex-start; flex-wrap: wrap; }
    .big .num { font-size: 34px; line-height: 1.1; }
    .chart-box { position: relative; height: 300px; }
    .donut-box { position: relative; height: 210px; margin: 8px 0 16px; }
    .donut-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none; }
    .donut-center .num { font-size: 26px; }
    .legend { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    .legend li { display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: var(--soft); border-radius: 14px; }
    .legend .grow { flex: 1; font-weight: 600; }
    .swatch { width: 12px; height: 12px; border-radius: 4px; flex: none; }
    .center { text-align: center; }
  `,
})
export class AnalyticsPage implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private translate = inject(TranslateService);
  private theme = inject(ThemeService);
  private lang = inject(LanguageService);

  readonly periods: Period[] = ['week', 'month'];
  readonly period = signal<Period>('week');
  readonly days = signal<DayCalories[]>([]);
  readonly macros = signal<MacroTotals>({ protein: 0, carbs: 0, fat: 0 });
  readonly loaded = signal(false);

  private lineCanvas = viewChild.required<ElementRef<HTMLCanvasElement>>('lineChart');
  private donutCanvas = viewChild.required<ElementRef<HTMLCanvasElement>>('donutChart');
  private lineChart: Chart<'line', (number | null)[]> | null = null;
  private donutChart: Chart | null = null;
  private request = 0; // ignore late answers after the user switched Week/Month again

  /** Days with at least one meal: empty days would pull the average down to nonsense. */
  readonly loggedDays = computed(() => this.days().filter((d) => d.calories > 0).length);
  readonly average = computed(() => {
    const logged = this.days().filter((d) => d.calories > 0);
    return logged.length ? logged.reduce((sum, d) => sum + d.calories, 0) / logged.length : 0;
  });
  readonly daysOnGoal = computed(() => this.days().filter((d) => d.calories > 0 && d.calories <= d.goal).length);

  /** Calories from macros (1 g protein/carbs = 4 kcal, 1 g fat = 9 kcal). */
  readonly macroKcal = computed(() => {
    const m = this.macros();
    return m.protein * 4 + m.carbs * 4 + m.fat * 9;
  });
  readonly macroRows = computed(() => {
    const m = this.macros();
    const total = this.macroKcal() || 1;
    const perDay = this.loggedDays() || 1;
    return [
      { key: 'nutrients.protein', color: 'var(--saffron)', grams: m.protein / perDay, pct: (m.protein * 4 * 100) / total },
      { key: 'nutrients.carbs', color: 'var(--mint)', grams: m.carbs / perDay, pct: (m.carbs * 4 * 100) / total },
      { key: 'nutrients.fat', color: 'var(--rose)', grams: m.fat / perDay, pct: (m.fat * 9 * 100) / total },
    ];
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
    this.api.weekly(PERIOD_DAYS[this.period()]).subscribe((days) => {
      if (id !== this.request) return;
      this.days.set(days);
      // Macros: one summary per day with meals (at most 30 small requests, all at the same time)
      const withMeals = days.filter((d) => d.calories > 0);
      const calls = withMeals.map((d) => this.api.summary(d.date));
      (calls.length ? forkJoin(calls) : of([] as DaySummary[])).subscribe((summaries) => {
        if (id !== this.request) return;
        this.macros.set(
          summaries.reduce(
            (acc, s) => ({
              protein: acc.protein + s.totals.protein,
              carbs: acc.carbs + s.totals.carbs,
              fat: acc.fat + s.totals.fat,
            }),
            { protein: 0, carbs: 0, fat: 0 },
          ),
        );
        this.loaded.set(true);
        this.draw();
      });
    });
  }

  /** (Re)creates both charts with the current data, language and theme colours. */
  private draw(): void {
    const days = this.days();
    if (!days.length) return;
    const keys = ['dashboard.dailyGoal', 'common.kcal', 'nutrients.protein', 'nutrients.carbs', 'nutrients.fat', ...WEEKDAY_KEYS];
    // get() waits until the language file is loaded, so we never show raw keys
    this.translate.get(keys).subscribe((t) => {
      const accent = css('--accent');
      const muted = css('--muted');
      const grid = css('--soft');
      const card = css('--card');
      const goal = days[days.length - 1].goal;
      const month = this.period() === 'month';

      // Week: "Mon 7"; month: just the day number (30 labels would not fit)
      const labels = days.map((d) => {
        const day = parseDay(d.date);
        return month ? String(day.getDate()) : `${t[WEEKDAY_KEYS[day.getDay()]]} ${day.getDate()}`;
      });

      this.lineChart?.destroy(); // Chart.js cannot change everything in place, so we draw a new one
      this.lineChart = new Chart<'line', (number | null)[]>(this.lineCanvas().nativeElement, {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: t['common.kcal'],
              data: days.map((d) => d.calories),
              borderColor: accent,
              borderWidth: 3,
              tension: 0.4, // smooth curve
              fill: 'origin',
              // soft green fill that fades out towards the bottom
              backgroundColor: (ctx) => {
                const area = ctx.chart.chartArea;
                if (!area) return withAlpha(accent, 0.15);
                const g = ctx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
                g.addColorStop(0, withAlpha(accent, 0.28));
                g.addColorStop(1, withAlpha(accent, 0.02));
                return g;
              },
              pointRadius: month ? 0 : 4,
              pointHoverRadius: 6,
              pointBackgroundColor: card,
              pointBorderColor: accent,
              pointBorderWidth: 2,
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
            legend: { labels: { color: muted, font: CHART_FONT, boxWidth: 12, boxHeight: 12, useBorderRadius: true, borderRadius: 3 } },
          },
          scales: {
            x: { grid: { display: false }, border: { display: false }, ticks: { color: muted, font: CHART_FONT, maxRotation: 0, autoSkipPadding: 8 } },
            y: {
              beginAtZero: true, suggestedMax: goal * 1.1,
              grid: { color: grid }, border: { display: false }, ticks: { color: muted, font: CHART_FONT },
            },
          },
        },
        plugins: [goalLinePlugin<'line'>(goal, GOAL_DATASET, muted)],
      });

      const rows = this.macroRows();
      this.donutChart?.destroy();
      this.donutChart = new Chart(this.donutCanvas().nativeElement, {
        type: 'doughnut',
        data: {
          labels: [t['nutrients.protein'], t['nutrients.carbs'], t['nutrients.fat']],
          datasets: [{
            data: this.macroKcal() ? rows.map((r) => Math.round(r.pct)) : [],
            backgroundColor: [css('--saffron'), css('--mint'), css('--rose')],
            borderColor: card, // gaps between the slices in the card colour
            borderWidth: 3,
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '72%',
          plugins: {
            legend: { display: false }, // our own legend under the donut
            tooltip: { callbacks: { label: (item) => ` ${item.label}: ${item.parsed}%` } },
          },
        },
      });
    });
  }
}
