import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { Dish, MealPlanEntry, MealType } from '../../core/models';
import { dayString, initial, localToday, tintClass } from '../../core/ui';
import { WEEKDAY_KEYS, parseDay } from '../../shared/chart';
import { LocalDatePipe } from '../../shared/date.pipe';
import { NumPipe } from '../../shared/num.pipe';

const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];
const SEARCH_DELAY_MS = 250; // dish search: wait until the user stops typing
const MAX_RESULTS = 40; // dishes shown in the picker (the search narrows it down)
const MAX_PORTION = 2000; // same limit as the backend

/** "YYYY-MM-DD" + n days. parseDay() keeps the local date (no UTC shift). */
function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return dayString(d);
}

/** Monday of the week that contains `day`. getDay(): 0 = Sunday, 1 = Monday... */
function mondayOf(day: string): string {
  return addDays(day, -((parseDay(day).getDay() + 6) % 7));
}

/** Message under the day header: a translation key + its style. */
interface Notice {
  key: string;
  kind: 'ok' | 'warn' | 'error';
}

/**
 * Weekly meal planner: week strip (Mon..Sun), the selected day with 4 meal rows of dish cards,
 * planned kcal vs the daily goal, "Plan my day with AI" and "Log this meal".
 */
@Component({
  selector: 'app-meal-plan',
  imports: [FormsModule, TranslatePipe, NumPipe, LocalDatePipe],
  template: `
    <div class="page-head">
      <div class="head-text">
        <h1>{{ 'plan.title' | translate }}</h1>
        <span class="muted">{{ 'plan.subtitle' | translate }}</span>
      </div>
      <div class="week-nav">
        <button type="button" class="arrow-btn" (click)="moveWeek(-1)" [attr.aria-label]="'plan.prevWeek' | translate" [title]="'plan.prevWeek' | translate">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
        </button>
        <span class="week-label">{{ weekFirst() | localDate: 'short' }} – {{ weekLast() | localDate: 'short' }}</span>
        <button type="button" class="arrow-btn" (click)="moveWeek(1)" [attr.aria-label]="'plan.nextWeek' | translate" [title]="'plan.nextWeek' | translate">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        </button>
        @if (weekStart() !== thisMonday) {
          <button type="button" class="btn secondary sm" (click)="goToday()">{{ 'plan.thisWeek' | translate }}</button>
        }
      </div>
    </div>

    <!-- Week strip: one button per day, today highlighted, a small bar = planned kcal vs goal -->
    <div class="week-strip" role="group" [attr.aria-label]="'plan.title' | translate">
      @for (d of days(); track d.date) {
        <button type="button" class="day-btn" [class.active]="d.date === selected()" [class.today]="d.isToday"
                [attr.aria-pressed]="d.date === selected()" (click)="selected.set(d.date)">
          <span class="day-name">{{ d.weekdayKey | translate }}</span>
          <span class="day-num">{{ d.dayNum }}</span>
          <span class="day-bar" [class.over]="d.over"><i [style.width.%]="d.pct"></i></span>
          <span class="day-kcal">{{ d.kcal ? (d.kcal | num) : '–' }}</span>
          @if (d.isToday) { <span class="sr-only">{{ 'plan.today' | translate }}</span> }
        </button>
      }
    </div>

    @if (loadError()) {
      <p class="error" role="alert">{{ 'plan.loadError' | translate }}</p>
    }

    <!-- The selected day -->
    <section class="card day-card rise">
      <div class="day-head">
        <div class="day-title">
          <h2>{{ selectedDate() | localDate: 'long' }}</h2>
          @if (selected() === today) { <span class="chip accent">{{ 'plan.today' | translate }}</span> }
        </div>
        <button type="button" class="btn ai-btn" (click)="planWithAi()" [disabled]="aiBusy() || isPast()"
                [title]="isPast() ? ('plan.aiPast' | translate) : ''">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.6L18 9.5l-4.2 1.9L12 16l-1.8-4.6L6 9.5l4.2-1.9z" /></svg>
          {{ (aiBusy() ? 'plan.aiBusy' : 'plan.aiButton') | translate }}
        </button>
      </div>

      <!-- planned kcal vs goal -->
      <div class="goal-line">
        <span>
          <strong class="num">{{ dayKcal() | num }}</strong>
          <span class="muted"> / {{ goal() | num }} {{ 'common.kcal' | translate }}</span>
        </span>
        <span class="small" [class.over-text]="dayKcal() > goal()" [class.muted]="dayKcal() <= goal()">
          @if (dayKcal() > goal()) { {{ 'plan.overGoal' | translate: { n: (dayKcal() - goal() | num) } }} }
          @else { {{ 'plan.leftGoal' | translate: { n: (goal() - dayKcal() | num) } }} }
        </span>
      </div>
      <div class="progress" [class.over]="dayKcal() > goal()" role="progressbar" aria-valuemin="0" [attr.aria-valuemax]="goal()"
           [attr.aria-valuenow]="dayKcal()" [attr.aria-label]="'plan.plannedKcal' | translate">
        <div [style.width.%]="dayPct()"></div>
      </div>

      @if (notice(); as n) {
        <p [class]="'notice ' + n.kind" role="status">{{ n.key | translate }}</p>
      }
      @if (isPast()) { <p class="muted small past-hint">{{ 'plan.aiPast' | translate }}</p> }

      @if (loading()) {
        <p class="muted">{{ 'common.loading' | translate }}</p>
      } @else {
        @for (row of rows(); track row.type) {
          <div class="meal-row">
            <div class="meal-row-head">
              <h3>{{ 'mealType.' + row.type | translate }}</h3>
              @if (row.kcal) { <span class="muted small">{{ row.kcal | num }} {{ 'common.kcal' | translate }}</span> }
            </div>
            <div class="plan-cards">
              @for (e of row.entries; track e.id) {
                <article class="plan-card" [class.logged]="e.is_logged">
                  <div class="photo plan-photo" [class]="tint(e.dish_detail.id)">
                    {{ initial(lang.localName(e.dish_detail)) }}
                    @if (e.dish_detail.image) { <img [src]="e.dish_detail.image" alt="" loading="lazy" (error)="$any($event.target).style.display = 'none'" /> }
                    @if (e.is_logged) {
                      <span class="check" [attr.aria-label]="'plan.logged' | translate" [title]="'plan.logged' | translate">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                      </span>
                    }
                  </div>
                  <div class="plan-body">
                    <h4 class="ellipsis" [title]="lang.localName(e.dish_detail)">{{ lang.localName(e.dish_detail) }}</h4>
                    @if (editingId() === e.id) {
                      <form class="portion-form" (ngSubmit)="savePortion(e)">
                        <label class="sr-only" [for]="'grams-' + e.id">{{ 'plan.grams' | translate }}</label>
                        <input [id]="'grams-' + e.id" name="grams" type="number" min="1" [max]="maxPortion" step="10"
                               [(ngModel)]="editGrams" required />
                        <span class="muted small">{{ 'common.g' | translate }}</span>
                        <button class="btn sm" type="submit" [disabled]="busyId() === e.id || !validGrams()">{{ 'common.save' | translate }}</button>
                        <button class="btn ghost sm" type="button" (click)="editingId.set(null)">{{ 'common.cancel' | translate }}</button>
                      </form>
                    } @else {
                      <div class="muted small">{{ e.portion_grams | num }} {{ 'common.g' | translate }} · <strong class="kcal">{{ e.calories | num }}</strong> {{ 'common.kcal' | translate }}</div>
                      <div class="card-actions">
                        @if (e.is_logged) {
                          <span class="chip accent">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                            {{ 'plan.logged' | translate }}
                          </span>
                        } @else if (canLog()) {
                          <button type="button" class="btn sm" [disabled]="busyId() === e.id" (click)="log(e)">{{ 'plan.log' | translate }}</button>
                        }
                        <span class="grow"></span>
                        @if (!e.is_logged) {
                          <button type="button" class="icon-action" [disabled]="busyId() === e.id" (click)="startEdit(e)"
                                  [attr.aria-label]="'plan.changePortion' | translate" [title]="'plan.changePortion' | translate">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" /></svg>
                          </button>
                        }
                        <button type="button" class="icon-action danger-text" [disabled]="busyId() === e.id" (click)="remove(e)"
                                [attr.aria-label]="'common.delete' | translate" [title]="'common.delete' | translate">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
                        </button>
                      </div>
                    }
                  </div>
                </article>
              }
              <button type="button" class="add-card" (click)="openPicker(row.type)"
                      [attr.aria-label]="'plan.addTo' | translate: { meal: ('mealType.' + row.type | translate) }">
                <span class="plus" aria-hidden="true">+</span>
                @if (!row.entries.length) { <span class="small">{{ 'plan.add' | translate }}</span> }
              </button>
            </div>
          </div>
        }
      }
    </section>

    <!-- Dish picker: native <dialog> (Esc and the backdrop close it) -->
    <dialog #picker class="picker" (close)="pickerType.set(null)" (click)="onDialogClick($event)">
      @if (pickerType(); as type) {
        <div class="picker-head">
          <h2>{{ 'plan.addTo' | translate: { meal: ('mealType.' + type | translate) } }}</h2>
          <button type="button" class="icon-action" (click)="closePicker()" [attr.aria-label]="'common.cancel' | translate">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <label class="search-field">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
          <span class="sr-only">{{ 'addMeal.searchDish' | translate }}</span>
          <input #pickerInput type="search" [(ngModel)]="query" (ngModelChange)="searches.next($event)" [placeholder]="'common.searchPlaceholder' | translate" />
        </label>
        <div class="picker-list">
          @if (searching() && !results().length) {
            <p class="muted">{{ 'common.loading' | translate }}</p>
          } @else {
            @for (d of results(); track d.id) {
              <button type="button" class="pick-row" [disabled]="adding()" (click)="pick(d)">
                <span class="photo pick-photo" [class]="tint(d.id)">
                  {{ initial(lang.localName(d)) }}
                  @if (d.image) { <img [src]="d.image" alt="" loading="lazy" (error)="$any($event.target).style.display = 'none'" /> }
                </span>
                <span class="grow">
                  <strong class="ellipsis">{{ lang.localName(d) }}</strong>
                  <span class="muted small">{{ d.default_portion_grams | num }} {{ 'common.g' | translate }} · {{ portionKcal(d) | num }} {{ 'common.kcal' | translate }}</span>
                </span>
                <span class="plus-sm" aria-hidden="true">+</span>
              </button>
            } @empty {
              <p class="muted">{{ 'common.nothingFound' | translate }}</p>
            }
          }
        </div>
      }
    </dialog>
  `,
  styles: `
    .head-text { flex-direction: column; align-items: flex-start !important; gap: 4px !important; }
    .week-nav { gap: 10px; }
    .week-nav .arrow-btn { border: 0; cursor: pointer; }
    .week-label { font-weight: 700; min-width: 120px; text-align: center; }

    .week-strip { display: grid; grid-template-columns: repeat(7, minmax(64px, 1fr)); gap: 10px; overflow-x: auto; padding: 2px 2px 14px; }
    .day-btn {
      display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 12px 6px;
      border: 1px solid var(--border); border-radius: 18px; background: var(--card); color: var(--text);
      font: inherit; cursor: pointer; transition: background-color 0.15s ease, border-color 0.15s ease;
    }
    .day-btn:hover { background: var(--soft); }
    .day-btn.today { border-color: var(--accent); border-width: 2px; padding: 11px 5px; }
    .day-btn.today .day-name { color: var(--accent); }
    .day-btn.active { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .day-btn.active .day-name, .day-btn.active .day-kcal { color: var(--on-accent); }
    .day-name { font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; }
    .day-num { font-family: var(--font-head); font-size: 22px; font-weight: 800; line-height: 1; }
    .day-kcal { font-size: 11px; color: var(--muted); }
    .day-bar { width: 70%; height: 5px; border-radius: 3px; background: var(--soft); overflow: hidden; }
    .day-bar i { display: block; height: 100%; background: var(--accent); }
    .day-btn.active .day-bar { background: color-mix(in srgb, var(--on-accent) 30%, transparent); }
    .day-btn.active .day-bar i { background: var(--on-accent); }
    .day-bar.over i, .day-btn.active .day-bar.over i { background: var(--warm); }

    .day-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 14px; }
    .day-title { display: flex; align-items: center; gap: 10px; }
    .day-title h2 { margin: 0; }
    .goal-line { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
    .goal-line .num { font-size: 22px; }
    .notice { margin: 14px 0 0; padding: 10px 14px; border-radius: 14px; font-weight: 600; }
    .notice.ok { background: var(--accent-soft); color: var(--accent); }
    .notice.warn, .notice.error { background: var(--warn-bg); color: var(--warn-text); }
    .past-hint { margin: 10px 0 0; }

    .meal-row { padding: 16px 0 4px; border-bottom: 1px solid var(--soft); }
    .meal-row:last-child { border-bottom: 0; }
    .meal-row-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 10px; }
    .plan-cards { display: flex; gap: 14px; overflow-x: auto; padding: 2px 2px 12px; }
    .plan-card {
      flex: 0 0 210px; display: flex; flex-direction: column; gap: 8px; padding: 8px 8px 12px;
      border-radius: 20px; background: var(--card); border: 1px solid var(--border);
    }
    .plan-card.logged { border-color: var(--accent); }
    .plan-photo { aspect-ratio: 16 / 10; font-size: 28px; }
    .check {
      position: absolute; top: 8px; right: 8px; z-index: 1; width: 28px; height: 28px; border-radius: 50%;
      display: grid; place-items: center; background: var(--accent); color: var(--on-accent);
    }
    .plan-body { padding: 0 4px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
    .plan-body h4 { margin: 0; font-family: var(--font-head); font-size: 15px; font-weight: 700; }
    .kcal { color: var(--text); }
    .ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }
    .card-actions { display: flex; align-items: center; gap: 4px; min-height: 34px; }
    .grow { flex: 1; min-width: 0; }
    .icon-action {
      width: 34px; height: 34px; flex: none; display: grid; place-items: center; border: 0; border-radius: 50%;
      background: transparent; color: var(--muted); cursor: pointer;
    }
    .icon-action:hover { background: var(--soft); color: var(--text); }
    .icon-action.danger-text:hover { color: var(--danger); }
    .icon-action:disabled { opacity: 0.4; cursor: default; }
    .portion-form { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .portion-form input { width: 84px; min-height: 34px; margin: 0; padding: 4px 10px; }
    .add-card {
      flex: 0 0 120px; min-height: 120px; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 6px; border: 2px dashed var(--border); border-radius: 20px; background: transparent; color: var(--muted);
      font: inherit; font-weight: 600; cursor: pointer;
    }
    .add-card:hover { border-color: var(--accent); color: var(--accent); }
    .add-card .plus {
      width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center;
      background: var(--soft); font-size: 22px; line-height: 1;
    }

    .picker {
      width: min(520px, calc(100vw - 32px)); max-height: min(640px, calc(100vh - 64px)); padding: 20px;
      border: 0; border-radius: 24px; background: var(--card); color: var(--text); box-shadow: var(--shadow);
    }
    .picker[open] { display: flex; flex-direction: column; gap: 12px; }
    .picker::backdrop { background: rgba(0, 0, 0, 0.45); }
    .picker-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .picker-head h2 { margin: 0; }
    .picker-list { overflow-y: auto; min-height: 120px; display: flex; flex-direction: column; gap: 4px; }
    .pick-row {
      display: flex; align-items: center; gap: 12px; width: 100%; padding: 8px; border: 0; border-radius: 16px;
      background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer;
    }
    .pick-row:hover { background: var(--soft); }
    .pick-row .grow { display: flex; flex-direction: column; }
    .pick-photo { width: 48px; height: 48px; flex: none; border-radius: 12px; font-size: 18px; }
    .plus-sm { color: var(--accent); font-size: 22px; font-weight: 700; padding: 0 6px; }

    @media (max-width: 600px) {
      .week-strip { gap: 6px; grid-template-columns: repeat(7, minmax(46px, 1fr)); }
      .day-btn { padding: 10px 2px; }
      .day-btn.today { padding: 9px 1px; }
      .day-kcal { display: none; }
      .ai-btn { width: 100%; }
    }
  `,
})
export class MealPlanPage implements OnInit {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);

  protected readonly initial = initial;
  protected readonly tint = tintClass;
  protected readonly maxPortion = MAX_PORTION;
  protected readonly today = localToday();
  protected readonly thisMonday = mondayOf(this.today);

  readonly weekStart = signal(this.thisMonday);
  readonly selected = signal(this.today);
  readonly entries = signal<MealPlanEntry[]>([]);
  readonly goal = signal(2000); // replaced by the user's goal from /api/goal/
  readonly loading = signal(true);
  readonly loadError = signal(false);
  readonly notice = signal<Notice | null>(null);
  readonly aiBusy = signal(false);
  /** The card that is waiting for the server (its buttons are disabled). */
  readonly busyId = signal<number | null>(null);
  readonly editingId = signal<number | null>(null);
  editGrams = 0;

  // Dish picker
  readonly pickerType = signal<MealType | null>(null);
  readonly results = signal<Dish[]>([]);
  readonly searching = signal(false);
  readonly adding = signal(false);
  query = '';
  readonly searches = new Subject<string>();
  private picker = viewChild.required<ElementRef<HTMLDialogElement>>('picker');
  private pickerInput = viewChild<ElementRef<HTMLInputElement>>('pickerInput');

  readonly weekFirst = computed(() => parseDay(this.weekStart()));
  readonly weekLast = computed(() => parseDay(addDays(this.weekStart(), 6)));
  readonly selectedDate = computed(() => parseDay(this.selected()));
  readonly isPast = computed(() => this.selected() < this.today);
  /** "Log this meal" only on today and past days (the backend refuses future days). */
  readonly canLog = computed(() => this.selected() <= this.today);

  /** The 7 buttons of the week strip. */
  readonly days = computed(() =>
    Array.from({ length: 7 }, (_, i) => {
      const date = addDays(this.weekStart(), i);
      const d = parseDay(date);
      const kcal = this.kcalOf(date);
      return {
        date,
        dayNum: d.getDate(),
        weekdayKey: WEEKDAY_KEYS[d.getDay()],
        isToday: date === this.today,
        kcal,
        pct: this.goal() ? Math.min(100, (kcal / this.goal()) * 100) : 0,
        over: kcal > this.goal(),
      };
    }),
  );

  /** The selected day's 4 meal rows (breakfast, lunch, dinner, snack). */
  readonly rows = computed(() => {
    const day = this.entries().filter((e) => e.date === this.selected());
    return MEAL_ORDER.map((type) => {
      const entries = day.filter((e) => e.meal_type === type);
      return { type, entries, kcal: entries.reduce((sum, e) => sum + e.calories, 0) };
    });
  });
  readonly dayKcal = computed(() => Math.round(this.kcalOf(this.selected())));
  readonly dayPct = computed(() => (this.goal() ? Math.min(100, (this.dayKcal() / this.goal()) * 100) : 0));

  constructor() {
    // Picker search: debounced, the whole catalog, only the latest answer counts
    this.searches
      .pipe(
        debounceTime(SEARCH_DELAY_MS),
        switchMap((term) => {
          this.searching.set(true);
          return this.api.allDishes(term.trim()).pipe(catchError(() => of([] as Dish[])));
        }),
        takeUntilDestroyed(),
      )
      .subscribe((dishes) => {
        this.results.set(dishes.slice(0, MAX_RESULTS));
        this.searching.set(false);
      });
  }

  ngOnInit(): void {
    this.api.goal().subscribe({ next: (g) => this.goal.set(g.daily_calories), error: () => {} });
    this.load();
  }

  /** Loads the entries of the current week. A late answer for another week is ignored. */
  private load(): void {
    const start = this.weekStart();
    this.loading.set(true);
    this.loadError.set(false);
    this.api.plan(start).subscribe({
      next: (entries) => {
        if (start !== this.weekStart()) return;
        this.entries.set(entries);
        this.loading.set(false);
      },
      error: () => {
        if (start !== this.weekStart()) return;
        this.entries.set([]);
        this.loading.set(false);
        this.loadError.set(true);
      },
    });
  }

  private kcalOf(date: string): number {
    return this.entries()
      .filter((e) => e.date === date)
      .reduce((sum, e) => sum + e.calories, 0);
  }

  /** Arrows: previous / next week. Today is selected if it is in that week, else Monday. */
  moveWeek(step: number): void {
    this.showWeek(addDays(this.weekStart(), step * 7));
  }

  goToday(): void {
    this.showWeek(this.thisMonday);
  }

  private showWeek(start: string): void {
    this.weekStart.set(start);
    const end = addDays(start, 6);
    this.selected.set(this.today >= start && this.today <= end ? this.today : start);
    this.notice.set(null);
    this.editingId.set(null);
    this.load();
  }

  /** Replaces one entry in the list with the server's new version. */
  private replace(entry: MealPlanEntry): void {
    this.entries.update((list) => list.map((e) => (e.id === entry.id ? entry : e)));
  }

  private fail(key = 'plan.saveError'): void {
    this.busyId.set(null);
    this.notice.set({ key, kind: 'error' });
  }

  // --- card actions ---

  startEdit(e: MealPlanEntry): void {
    this.editGrams = e.portion_grams;
    this.editingId.set(e.id);
  }

  validGrams(): boolean {
    return Number.isInteger(this.editGrams) && this.editGrams >= 1 && this.editGrams <= MAX_PORTION;
  }

  savePortion(e: MealPlanEntry): void {
    if (!this.validGrams()) return;
    this.busyId.set(e.id);
    this.api.updatePlanEntry(e.id, { portion_grams: this.editGrams }).subscribe({
      next: (updated) => {
        this.replace(updated);
        this.busyId.set(null);
        this.editingId.set(null);
      },
      error: () => this.fail(),
    });
  }

  remove(e: MealPlanEntry): void {
    this.busyId.set(e.id);
    this.api.deletePlanEntry(e.id).subscribe({
      next: () => {
        this.entries.update((list) => list.filter((x) => x.id !== e.id));
        this.busyId.set(null);
      },
      error: () => this.fail(),
    });
  }

  /** "Log this meal": the backend creates the Meal; the card gets a check mark. */
  log(e: MealPlanEntry): void {
    this.busyId.set(e.id);
    this.api.logPlanEntry(e.id).subscribe({
      next: (updated) => {
        this.replace(updated);
        this.busyId.set(null);
        this.notice.set({ key: 'plan.loggedNotice', kind: 'ok' });
      },
      error: () => this.fail('plan.logError'),
    });
  }

  // --- AI ---

  /** Fills the empty meals of the selected day. 400 = the day is already full. */
  planWithAi(): void {
    if (this.aiBusy() || this.isPast()) return;
    const day = this.selected();
    this.aiBusy.set(true);
    this.notice.set(null);
    this.api.aiPlan(day).subscribe({
      next: (res) => {
        this.entries.update((list) => [...list, ...res.entries]);
        this.aiBusy.set(false);
        this.notice.set(
          res.source === 'gemini' ? { key: 'plan.aiDone', kind: 'ok' } : { key: 'plan.aiBasic', kind: 'warn' },
        );
      },
      error: (err: HttpErrorResponse) => {
        this.aiBusy.set(false);
        this.notice.set({ key: err.status === 400 ? 'plan.aiFull' : 'plan.aiError', kind: 'error' });
      },
    });
  }

  // --- dish picker ---

  openPicker(type: MealType): void {
    this.pickerType.set(type);
    this.notice.set(null);
    this.query = '';
    this.searches.next('');
    this.picker().nativeElement.showModal();
    setTimeout(() => this.pickerInput()?.nativeElement.focus()); // after the dialog content is drawn
  }

  closePicker(): void {
    this.picker().nativeElement.close(); // fires (close) -> pickerType = null
  }

  /** A click on the dark backdrop (the dialog element itself, not its content) closes it. */
  onDialogClick(event: MouseEvent): void {
    if (event.target === this.picker().nativeElement) this.closePicker();
  }

  /** kcal of the dish's usual portion (shown in the picker). */
  portionKcal(d: Dish): number {
    return (Number(d.calories) * d.default_portion_grams) / 100;
  }

  /** Adds the dish with its usual portion to the selected day and meal. */
  pick(d: Dish): void {
    const type = this.pickerType();
    if (!type || this.adding()) return;
    this.adding.set(true);
    this.api.addPlanEntry({ date: this.selected(), meal_type: type, dish: d.id }).subscribe({
      next: (entry) => {
        this.entries.update((list) => [...list, entry]);
        this.adding.set(false);
        this.closePicker();
      },
      error: () => {
        this.adding.set(false);
        this.closePicker();
        this.fail();
      },
    });
  }
}
