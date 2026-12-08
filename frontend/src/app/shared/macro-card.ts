import { Component, ElementRef, booleanAttribute, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../core/api.service';
import { GOAL_LIMITS, GoalField, goalValueValid } from '../core/goal-limits';
import { NutritionGoal } from '../core/models';
import { NumPipe } from './num.pipe';

// Donut size (SVG units)
const DONUT_R = 40;
const DONUT_C = 2 * Math.PI * DONUT_R;

// kcal per gram: protein and carbs 4, fat 9
const KCAL_PER_G = { protein: 4, fat: 9, carbs: 4 };

// "Split by calories": share of the daily kcal for each nutrient
const SPLIT = { protein: 0.25, fat: 0.3, carbs: 0.45 };

// Warn when the macros add up to more than 10 % away from the daily kcal
const SUM_TOLERANCE = 0.1;

// Short names used in this card -> the API fields with limits (core/goal-limits.ts)
const FIELD: Record<'kcal' | 'protein' | 'fat' | 'carbs', GoalField> = {
  kcal: 'daily_calories',
  protein: 'daily_protein',
  fat: 'daily_fat',
  carbs: 'daily_carbs',
};
type Field = keyof typeof FIELD;
const LIMITS = {
  kcal: GOAL_LIMITS.daily_calories,
  protein: GOAL_LIMITS.daily_protein,
  fat: GOAL_LIMITS.daily_fat,
  carbs: GOAL_LIMITS.daily_carbs,
};

/** What was eaten: today (dashboard) or the average per logged day (analytics). */
export interface MacroTotals {
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
}

/** A whole number inside the allowed range. */
function valid(field: Field, value: number | null): boolean {
  return goalValueValid(FIELD[field], value);
}

/**
 * The "Macros" card used by the dashboard and the analytics page.
 * Donut = share of kcal from protein / carbs / fat, centre = kcal eaten.
 * Each legend row: eaten g / goal g, a thin bar (warm colour when over the goal) and the % of kcal.
 * The pencil opens an inline editor of the daily goals (PATCH /api/goal/); after saving
 * the card emits `saved` with the new goal so the page can update the other cards too.
 */
@Component({
  selector: 'app-macro-card',
  imports: [FormsModule, TranslatePipe, NumPipe],
  template: `
    <div class="card-head mc-head">
      @if (compact()) {
        <div class="card-title mc-title">{{ 'analytics.macros' | translate }}</div>
      } @else {
        <h2>{{ 'analytics.macros' | translate }}</h2>
      }
      @if (!editing()) {
        <button type="button" class="mc-pencil" [disabled]="!goal()" (click)="openEditor()"
                [attr.aria-label]="'macros.edit' | translate" [title]="'macros.edit' | translate">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" /></svg>
        </button>
      }
    </div>

    @if (!editing()) {
      <div class="mc-body">
        <div class="mc-donut">
          <svg width="104" height="104" viewBox="0 0 104 104" role="img" [attr.aria-label]="'analytics.macrosHint' | translate">
            <circle cx="52" cy="52" [attr.r]="donutR" class="ring-bg" />
            @for (a of donut(); track a.color) {
              <circle cx="52" cy="52" [attr.r]="donutR" fill="none" stroke-width="14" [style.stroke]="a.color"
                      [attr.stroke-dasharray]="a.dash" [attr.stroke-dashoffset]="a.offset" transform="rotate(-90 52 52)" />
            }
          </svg>
          <div class="mc-center">
            <strong class="num">{{ totals().calories | num }}</strong>
            <span class="muted">{{ (perDay() ? 'macros.perDay' : 'common.kcal') | translate }}</span>
          </div>
        </div>

        <ul class="mc-rows">
          @for (r of rows(); track r.key) {
            <li>
              <div class="mc-line">
                <i [style.background]="r.color"></i>
                <span class="grow">{{ r.key | translate }}</span>
                <span class="num" [class.over-text]="r.over">
                  <strong>{{ r.eaten | num }}</strong>
                  @if (r.goal) { / {{ r.goal | num }} }
                  {{ 'common.g' | translate }}
                </span>
              </div>
              <div class="mc-line">
                <div class="mc-bar" role="img"
                     [attr.aria-label]="'macros.rowLabel' | translate: { name: (r.key | translate), eaten: (r.eaten | num), goal: (r.goal | num) }">
                  <div [style.width.%]="r.barPct" [style.background]="r.over ? 'var(--warm)' : r.color"></div>
                </div>
                <span class="muted mc-share" [title]="'macros.ofKcal' | translate: { n: (r.share | num) }">{{ r.share | num }}%</span>
              </div>
            </li>
          }
        </ul>
      </div>
    } @else {
      <!-- Inline editor of the daily goals -->
      <form class="mc-form" (ngSubmit)="save()" (keydown.escape)="editing.set(false)" novalidate>
        <div class="mc-grid">
          <label class="mc-wide">{{ 'macros.kcalPerDay' | translate }}
            <input #kcalInput type="number" name="kcal" inputmode="numeric" step="1"
                   [min]="limits.kcal[0]" [max]="limits.kcal[1]" [class.invalid]="!valid('kcal', kcal())"
                   [ngModel]="kcal()" (ngModelChange)="kcal.set($event)" />
          </label>
          <label>{{ 'nutrients.protein' | translate }}, {{ 'common.g' | translate }}
            <input type="number" name="protein" inputmode="numeric" step="1"
                   [min]="limits.protein[0]" [max]="limits.protein[1]" [class.invalid]="!valid('protein', protein())"
                   [ngModel]="protein()" (ngModelChange)="protein.set($event)" />
          </label>
          <label>{{ 'nutrients.fat' | translate }}, {{ 'common.g' | translate }}
            <input type="number" name="fat" inputmode="numeric" step="1"
                   [min]="limits.fat[0]" [max]="limits.fat[1]" [class.invalid]="!valid('fat', fat())"
                   [ngModel]="fat()" (ngModelChange)="fat.set($event)" />
          </label>
          <label>{{ 'nutrients.carbs' | translate }}, {{ 'common.g' | translate }}
            <input type="number" name="carbs" inputmode="numeric" step="1"
                   [min]="limits.carbs[0]" [max]="limits.carbs[1]" [class.invalid]="!valid('carbs', carbs())"
                   [ngModel]="carbs()" (ngModelChange)="carbs.set($event)" />
          </label>
        </div>

        <!-- Live check: grams -> kcal, added up -->
        <p class="small mc-sum" aria-live="polite">
          {{ 'nutrients.protein' | translate }} {{ kcalOf('protein') | num }} {{ 'common.kcal' | translate }} ·
          {{ 'nutrients.fat' | translate }} {{ kcalOf('fat') | num }} {{ 'common.kcal' | translate }} ·
          {{ 'nutrients.carbs' | translate }} {{ kcalOf('carbs') | num }} {{ 'common.kcal' | translate }}
          = <strong>{{ sum() | num }} {{ 'common.kcal' | translate }}</strong>
        </p>
        @if (sumOff(); as off) {
          <p class="small mc-warn">{{ 'macros.sumWarn' | translate: { diff: (off | num), kcal: (kcal() | num) } }}</p>
        }
        @if (!formValid()) {
          <p class="small error">
            {{ 'macros.invalid' | translate: {
              kcalMin: (limits.kcal[0] | num), kcalMax: (limits.kcal[1] | num),
              p: (limits.protein[1] | num), f: (limits.fat[1] | num), c: (limits.carbs[1] | num) } }}
          </p>
        }
        @if (error()) { <p class="small error">{{ 'macros.saveError' | translate }}</p> }

        <div class="mc-actions">
          <button type="button" class="btn secondary sm" [disabled]="!valid('kcal', kcal())" (click)="split()"
                  [title]="'macros.splitHint' | translate">{{ 'macros.split' | translate }}</button>
          <span class="grow"></span>
          <button type="button" class="btn ghost sm" (click)="editing.set(false)">{{ 'common.cancel' | translate }}</button>
          <button type="submit" class="btn sm" [disabled]="!formValid() || busy()">{{ 'common.save' | translate }}</button>
        </div>
      </form>
    }
  `,
  styles: `
    :host { display: block; }
    .mc-head { margin-bottom: 10px; }
    .mc-title { margin: 0; }
    .mc-pencil {
      width: 32px; height: 32px; flex: none; display: grid; place-items: center;
      border: 1px solid var(--border); border-radius: 50%; background: var(--card); color: var(--muted); cursor: pointer;
      &:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
      &:disabled { opacity: 0.5; cursor: default; }
    }
    .mc-body { display: flex; align-items: center; gap: 16px; }
    .mc-donut { position: relative; width: 104px; height: 104px; flex: none; }
    .mc-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1.1; }
    .mc-center strong { font-family: var(--font-head); font-size: 19px; font-weight: 800; }
    .mc-center span { font-size: 11px; }
    .mc-rows { list-style: none; margin: 0; padding: 0; flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
    .mc-line { display: flex; align-items: center; gap: 8px; font-size: 13px; }
    .mc-line + .mc-line { margin-top: 4px; }
    .mc-line i { width: 10px; height: 10px; border-radius: 50%; flex: none; }
    .grow { flex: 1; min-width: 0; }
    .num { white-space: nowrap; }
    .mc-bar { flex: 1; height: 5px; border-radius: 3px; background: var(--soft); overflow: hidden; }
    .mc-bar > div { height: 100%; border-radius: 3px; transition: width 0.3s ease; }
    .mc-share { flex: none; min-width: 34px; text-align: right; font-size: 12px; }
    .mc-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 10px; }
    .mc-grid label { margin-bottom: 10px; min-width: 0; }
    .mc-grid .mc-wide { grid-column: 1 / -1; }
    .mc-grid input { min-height: 40px; padding: 8px 10px; }
    input.invalid { border-color: var(--danger); }
    .mc-sum { margin: 0 0 6px; color: var(--muted); }
    .mc-sum strong { color: var(--text); }
    .mc-warn { margin: 0 0 6px; color: var(--warm-text); font-weight: 600; }
    .error { margin: 0 0 6px; }
    .mc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
  `,
})
export class MacroCard {
  private api = inject(ApiService);

  /** Eaten kcal and grams (today, or the average per day). */
  readonly totals = input.required<MacroTotals>();
  readonly goal = input<NutritionGoal | null>(null);
  /** Dashboard stat card: small grey title instead of an h2. */
  readonly compact = input(false, { transform: booleanAttribute });
  /** Analytics: the centre says "kcal / day". */
  readonly perDay = input(false, { transform: booleanAttribute });
  /** The new goal after a successful save. */
  readonly saved = output<NutritionGoal>();

  protected readonly donutR = DONUT_R;
  protected readonly limits = LIMITS;
  protected readonly valid = valid;

  /** Legend rows in the donut order: protein, carbs, fat. */
  readonly rows = computed(() => {
    const t = this.totals();
    const g = this.goal();
    const parts = [
      { key: 'nutrients.protein', color: 'var(--saffron)', eaten: t.protein, goal: g?.daily_protein ?? 0, kcal: t.protein * KCAL_PER_G.protein },
      { key: 'nutrients.carbs', color: 'var(--mint)', eaten: t.carbs, goal: g?.daily_carbs ?? 0, kcal: t.carbs * KCAL_PER_G.carbs },
      { key: 'nutrients.fat', color: 'var(--rose)', eaten: t.fat, goal: g?.daily_fat ?? 0, kcal: t.fat * KCAL_PER_G.fat },
    ];
    const total = parts.reduce((sum, p) => sum + p.kcal, 0);
    return parts.map((p) => ({
      ...p,
      share: total ? (p.kcal / total) * 100 : 0, // % of the kcal from macros
      barPct: p.goal ? Math.min(100, (p.eaten / p.goal) * 100) : 0,
      // compare the rounded numbers the user sees: "110 / 110 g" is not "over"
      over: p.goal > 0 && Math.round(p.eaten) > p.goal,
    }));
  });

  /** Donut arcs: each starts where the previous ended; a small gap between them. */
  readonly donut = computed(() => {
    let start = 0;
    return this.rows().map((r) => {
      const len = (r.share / 100) * DONUT_C;
      const arc = { color: r.color, dash: `${Math.max(0, len - 2).toFixed(1)} ${DONUT_C.toFixed(1)}`, offset: (-start).toFixed(1) };
      start += len;
      return arc;
    });
  });

  // ---------- Editor ----------
  readonly editing = signal(false);
  readonly busy = signal(false);
  readonly error = signal(false);
  // number inputs give null when empty
  readonly kcal = signal<number | null>(null);
  readonly protein = signal<number | null>(null);
  readonly fat = signal<number | null>(null);
  readonly carbs = signal<number | null>(null);
  private kcalInput = viewChild<ElementRef<HTMLInputElement>>('kcalInput');

  readonly formValid = computed(
    () => valid('kcal', this.kcal()) && valid('protein', this.protein()) && valid('fat', this.fat()) && valid('carbs', this.carbs()),
  );

  /** kcal of what is typed for one nutrient (empty = 0). */
  kcalOf(n: 'protein' | 'fat' | 'carbs'): number {
    return (this[n]() ?? 0) * KCAL_PER_G[n];
  }
  readonly sum = computed(() => this.kcalOf('protein') + this.kcalOf('fat') + this.kcalOf('carbs'));

  /** How far (in %) the macros are from the daily kcal, or null when within 10 % (or kcal is invalid). */
  readonly sumOff = computed(() => {
    const kcal = this.kcal();
    if (!valid('kcal', kcal)) return null;
    const off = Math.abs(this.sum() - kcal!) / kcal!;
    return off > SUM_TOLERANCE ? off * 100 : null;
  });

  openEditor(): void {
    const g = this.goal();
    if (!g) return;
    this.kcal.set(g.daily_calories);
    this.protein.set(g.daily_protein);
    this.fat.set(g.daily_fat);
    this.carbs.set(g.daily_carbs);
    this.error.set(false);
    this.editing.set(true);
    setTimeout(() => this.kcalInput()?.nativeElement.focus()); // after Angular drew the form
  }

  /** "Split by calories": grams from the daily kcal (25 % protein, 30 % fat, 45 % carbs). */
  split(): void {
    const kcal = this.kcal();
    if (!valid('kcal', kcal)) return;
    this.protein.set(Math.round((kcal! * SPLIT.protein) / KCAL_PER_G.protein));
    this.fat.set(Math.round((kcal! * SPLIT.fat) / KCAL_PER_G.fat));
    this.carbs.set(Math.round((kcal! * SPLIT.carbs) / KCAL_PER_G.carbs));
  }

  save(): void {
    if (!this.formValid() || this.busy()) return;
    this.busy.set(true);
    this.error.set(false);
    this.api
      .updateGoal({ daily_calories: this.kcal()!, daily_protein: this.protein()!, daily_fat: this.fat()!, daily_carbs: this.carbs()! })
      .subscribe({
        next: (goal) => {
          this.busy.set(false);
          this.editing.set(false);
          this.saved.emit(goal);
        },
        error: () => {
          this.busy.set(false);
          this.error.set(true); // the form stays open with the typed numbers
        },
      });
  }
}
