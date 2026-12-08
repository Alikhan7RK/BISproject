import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { switchMap } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { ActivityLevel, GoalType, HealthProfileInput, Lang } from '../../core/models';
import { Plan, calculatePlan } from '../../core/plan';
import { ThemeService } from '../../core/theme.service';
import { NumPipe } from '../../shared/num.pipe';

type StepId = 'goal' | 'focus' | 'sex' | 'body' | 'activity' | 'restrictions' | 'conditions' | 'plan';
type ChoiceStep = 'goal' | 'focus' | 'sex' | 'activity' | 'restrictions' | 'conditions';

/**
 * One onboarding screen. All texts are translation keys built from the id:
 * onboarding.steps.<id>.kind/title/hint/why/whyText, options onboarding.opts.<id>.<code>,
 * the small grey line under an option onboarding.subs.<id>.<code>.
 */
interface Step {
  id: StepId;
  options?: string[]; // codes of the choices (sent to the API as they are)
  multi?: boolean; // checkboxes instead of radio buttons
  withSub?: boolean; // options have a second line
  hint?: boolean; // the title has a grey hint under it
  grid?: boolean; // options in two columns
}

const STEPS: Step[] = [
  { id: 'goal', options: ['lose', 'keep', 'gain'], withSub: true },
  { id: 'focus', options: ['nutrition', 'activity', 'habits', 'other'], multi: true, hint: true },
  { id: 'sex', options: ['male', 'female'], hint: true, grid: true },
  { id: 'body' },
  { id: 'activity', options: ['low', 'moderate', 'high'], withSub: true, hint: true },
  {
    id: 'restrictions', multi: true, hint: true, grid: true,
    options: ['gluten', 'dairy', 'nuts', 'eggs', 'seafood', 'vegetarian', 'halal', 'none'],
  },
  {
    id: 'conditions', multi: true, hint: true, grid: true,
    options: ['diabetes', 'hypertension', 'cholesterol', 'digestive', 'heart', 'thyroid', 'none', 'private'],
  },
  { id: 'plan' },
];
const PLAN_INDEX = STEPS.length - 1;
const QUESTION_STEPS = STEPS.length - 1; // "Step N of 7": the plan is not a question

/** Choosing one of these clears the others (and choosing another option clears them). */
const EXCLUSIVE = ['none', 'private'];

/** Body numbers on the "Your body" step. */
interface Body {
  birthYear: number;
  height: number;
  weight: number;
  target: number;
}

const DEFAULT_ANSWERS: Record<ChoiceStep, string[]> = {
  goal: ['keep'],
  focus: ['nutrition', 'habits'],
  sex: ['male'],
  activity: ['moderate'],
  restrictions: ['none'],
  conditions: ['none'],
};
const DEFAULT_BODY: Body = { birthYear: 2006, height: 177, weight: 75, target: 75 };

/**
 * /onboarding: 7 questions + "Your plan" (docs/design/Onboarding.dc.html).
 * The plan is calculated in the browser (core/plan.ts) and saved as the NutritionGoal with the
 * existing PATCH /api/goal/. The answers also go to PUT /api/profile/health/ if the backend has it.
 * Shown as a full-screen layer over the app (position: fixed), like the design.
 */
@Component({
  selector: 'app-onboarding',
  imports: [FormsModule, TranslatePipe, NumPipe],
  template: `
    <div class="ob">
      <!-- Left: dark green "why we ask" panel -->
      <aside class="ob-side">
        <svg class="ob-orn" width="420" height="294" viewBox="0 0 100 70" aria-hidden="true">
          <path d="M50 66C50 40 34 22 20 30 8 37 12 54 25 52c9-2 8-13 1-12M50 66C50 40 66 22 80 30c12 7 8 24-5 22-9-2-8-13-1-12M50 66V40"
                fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
        </svg>
        <div class="ob-brand">NutriScan</div>
        <div class="ob-stepno">{{ 'onboarding.stepOf' | translate: { n: stepNo(), total: total } }}</div>
        <div class="ob-big" aria-hidden="true">{{ isPlan() ? '✓' : bigNo() }}</div>
        <h2 class="ob-why">{{ 'onboarding.steps.' + step().id + '.why' | translate }}</h2>
        <p class="ob-why-text">{{ 'onboarding.steps.' + step().id + '.whyText' | translate }}</p>
        <div class="ob-controls">
          <div class="segmented" role="group" [attr.aria-label]="'nav.language' | translate">
            @for (l of lang.languages; track l.code) {
              <button type="button" [class.active]="lang.current() === l.code" [attr.aria-pressed]="lang.current() === l.code"
                      (click)="changeLanguage(l.code)">{{ l.label }}</button>
            }
          </div>
          <button type="button" class="ob-theme" (click)="theme.toggle()">
            {{ (theme.theme() === 'dark' ? 'onboarding.lightTheme' : 'onboarding.darkTheme') | translate }}
          </button>
        </div>
      </aside>

      <!-- Right: the question -->
      <main class="ob-main">
        <div class="ob-col">
          <div class="ob-progress" role="progressbar" [attr.aria-valuenow]="index() + 1" aria-valuemin="1" [attr.aria-valuemax]="steps.length">
            <span [style.width.%]="((index() + 1) / steps.length) * 100"></span>
          </div>
          <div class="row between ob-top">
            <span class="muted small">{{ 'onboarding.steps.' + step().id + '.kind' | translate }}</span>
            @if (!isPlan()) {
              <button type="button" class="ob-skip" (click)="skip()">{{ 'onboarding.skip' | translate }}</button>
            }
          </div>
          <h1 class="ob-title">{{ 'onboarding.steps.' + step().id + '.title' | translate }}</h1>
          @if (step().hint) { <p class="muted ob-hint">{{ 'onboarding.steps.' + step().id + '.hint' | translate }}</p> }

          <!-- Choice steps: big option buttons (radio or checkbox look) -->
          @if (step().options; as opts) {
            <div class="ob-opts" [class.two]="step().grid" [attr.role]="step().multi ? 'group' : 'radiogroup'">
              @for (code of opts; track code) {
                <button type="button" class="ob-opt" [class.on]="isOn(code)"
                        [attr.role]="step().multi ? 'checkbox' : 'radio'" [attr.aria-checked]="isOn(code)" (click)="pick(code)">
                  <span class="ob-opt-text">
                    <span class="ob-opt-label">{{ 'onboarding.opts.' + step().id + '.' + code | translate }}</span>
                    @if (step().withSub) { <span class="muted small">{{ 'onboarding.subs.' + step().id + '.' + code | translate }}</span> }
                  </span>
                  <span class="ob-tick" [class.square]="step().multi" aria-hidden="true">
                    @if (isOn(code)) {
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="M5 12l5 5 9-10" /></svg>
                    }
                  </span>
                </button>
              }
            </div>
          }

          <!-- Body step: four number fields -->
          @if (step().id === 'body') {
            <div class="ob-fields">
              <label class="ob-field">{{ 'onboarding.body.birthYear' | translate }}
                <span class="ob-input"><input type="number" inputmode="numeric" [(ngModel)]="body.birthYear" min="1920" [max]="maxYear" /></span>
              </label>
              <label class="ob-field">{{ 'onboarding.body.height' | translate }}
                <span class="ob-input"><input type="number" inputmode="decimal" [(ngModel)]="body.height" /><span class="muted">{{ 'profile.cm' | translate }}</span></span>
              </label>
              <label class="ob-field">{{ 'onboarding.body.weight' | translate }}
                <span class="ob-input"><input type="number" inputmode="decimal" [(ngModel)]="body.weight" /><span class="muted">{{ 'profile.kg' | translate }}</span></span>
              </label>
              <label class="ob-field">{{ 'onboarding.body.target' | translate }}
                <span class="ob-input"><input type="number" inputmode="decimal" [(ngModel)]="body.target" /><span class="muted">{{ 'profile.kg' | translate }}</span></span>
              </label>
            </div>
            @if (bodyError()) { <p class="error" role="alert">{{ 'onboarding.body.invalid' | translate }}</p> }
          }

          <!-- Your plan -->
          @if (isPlan() && plan(); as p) {
            <div class="ob-plan">
              <div class="ob-card ob-kcal">
                <div class="muted">{{ 'onboarding.plan.dailyGoal' | translate }}</div>
                <div class="ob-kcal-num">{{ p.kcal | num }} {{ 'common.kcal' | translate }}</div>
                <div class="muted small">
                  {{ 'onboarding.plan.bmr' | translate }} {{ p.bmr | num }} × {{ 'onboarding.plan.activity' | translate }} {{ p.factor | num: 3 }}
                  @if (p.adjust > 0) { + {{ p.adjust | num }} } @else if (p.adjust < 0) { − {{ -p.adjust | num }} }
                </div>
              </div>
              <div class="ob-tiles">
                <div class="ob-card ob-tile"><strong>{{ p.protein_g | num }} {{ 'common.g' | translate }}</strong><span class="muted small">{{ 'nutrients.protein' | translate }}</span></div>
                <div class="ob-card ob-tile"><strong>{{ p.fat_g | num }} {{ 'common.g' | translate }}</strong><span class="muted small">{{ 'nutrients.fat' | translate }}</span></div>
                <div class="ob-card ob-tile"><strong>{{ p.carbs_g | num }} {{ 'common.g' | translate }}</strong><span class="muted small">{{ 'nutrients.carbs' | translate }}</span></div>
                <div class="ob-card ob-tile"><strong>{{ p.water_ml / 1000 | num: 1 }} {{ 'onboarding.plan.liters' | translate }}</strong><span class="muted small">{{ 'onboarding.plan.water' | translate }}</span></div>
              </div>
              <div class="ob-card ob-summary">
                <strong>{{ 'onboarding.plan.restrictions' | translate }}:</strong>
                @for (c of orNone(answers().restrictions); track c; let last = $last) { {{ 'onboarding.opts.restrictions.' + c | translate }}{{ last ? '' : ',' }} }
                <br />
                <strong>{{ 'onboarding.plan.health' | translate }}:</strong>
                @for (c of orNone(answers().conditions); track c; let last = $last) { {{ 'onboarding.opts.conditions.' + c | translate }}{{ last ? '' : ',' }} }
              </div>
              <p class="muted small ob-note">{{ 'onboarding.plan.disclaimer' | translate }}</p>
            </div>
          }

          @if (saveError()) { <p class="error" role="alert">{{ 'onboarding.saveError' | translate }}</p> }

          <div class="ob-nav">
            <button type="button" class="ob-back" [attr.aria-label]="'common.back' | translate" (click)="back()">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
            </button>
            @if (isPlan()) {
              <button type="button" class="btn ob-next" (click)="finish()" [disabled]="saving()">{{ 'onboarding.start' | translate }}</button>
            } @else {
              <button type="button" class="btn ob-next" (click)="next()">{{ 'onboarding.next' | translate }}</button>
            }
          </div>
        </div>
      </main>
    </div>
  `,
  styles: `
    /* Full-screen layer over the app shell (sidebar, top bar, tab bar stay hidden behind it) */
    .ob { position: fixed; inset: 0; z-index: 100; overflow-y: auto; display: flex; flex-wrap: wrap; background: var(--bg); color: var(--text); }
    .ob-side { flex: 1 1 320px; box-sizing: border-box; padding: 40px; background: var(--hero); color: var(--hero-text);
      display: flex; flex-direction: column; gap: 18px; position: relative; overflow: hidden; border-radius: 0 32px 32px 0; }
    .ob-side > * { position: relative; }
    .ob-side > .ob-orn { position: absolute; left: -60px; top: 120px; opacity: 0.12; color: var(--hero-muted); }
    .ob-brand { font-family: var(--font-head); font-weight: 800; font-size: 20px; }
    .ob-stepno { margin-top: auto; font-size: 13px; color: var(--hero-muted); }
    .ob-big { font-family: var(--font-head); font-size: 72px; font-weight: 800; line-height: 1; color: var(--saffron); }
    .ob-why { margin: 0; font-family: var(--font-head); font-size: 30px; line-height: 1.15; color: var(--hero-text); }
    .ob-why-text { margin: 0; line-height: 1.55; color: var(--hero-soft); }
    .ob-controls { margin-top: auto; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .ob-controls .segmented { background: rgba(255, 255, 255, 0.1); min-width: 150px; }
    .ob-controls .segmented button { color: var(--hero-soft); }
    .ob-controls .segmented button.active { background: var(--saffron); color: var(--on-saffron); }
    .ob-theme { border: 1px solid rgba(255, 255, 255, 0.25); background: transparent; color: var(--hero-text); border-radius: 10px;
      padding: 0 14px; min-height: 44px; font: inherit; font-weight: 600; cursor: pointer; }
    .ob-main { flex: 999 1 520px; min-width: 0; box-sizing: border-box; padding: 40px 32px; display: flex; justify-content: center; }
    .ob-col { width: 100%; max-width: 560px; display: flex; flex-direction: column; gap: 22px; }
    .ob-progress { height: 6px; border-radius: 3px; background: var(--soft); overflow: hidden; }
    .ob-progress > span { display: block; height: 100%; background: var(--accent); border-radius: 3px; transition: width 0.25s ease; }
    .ob-top { flex-wrap: nowrap; }
    .ob-skip { border: 0; background: transparent; color: var(--muted); font: inherit; font-weight: 600; min-height: 44px; cursor: pointer; }
    .ob-title { margin: 0; font-family: var(--font-head); font-size: 30px; font-weight: 800; letter-spacing: -0.4px; }
    .ob-hint { margin: -10px 0 0; line-height: 1.5; }
    .ob-opts { display: flex; flex-direction: column; gap: 10px; }
    .ob-opts.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .ob-opt { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 16px 18px; min-height: 60px;
      border-radius: 18px; border: 2px solid var(--border); background: var(--card); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
    .ob-opt.on { border-color: var(--accent); background: var(--sel); }
    .ob-opt-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .ob-opt-label { font-weight: 700; font-size: 15px; }
    .ob-tick { width: 22px; height: 22px; flex: none; border-radius: 50%; display: grid; place-items: center;
      border: 2px solid var(--border); color: var(--on-accent); }
    .ob-tick.square { border-radius: 7px; }
    .ob-opt.on .ob-tick { border-color: var(--accent); background: var(--accent); }
    .ob-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    .ob-field { margin: 0; display: flex; flex-direction: column; gap: 6px; font-size: 14px; color: var(--text); }
    .ob-input { display: flex; align-items: center; gap: 8px; border: 1px solid var(--border); background: var(--card); border-radius: 12px; padding: 0 14px; min-height: 52px; }
    .ob-input:focus-within { border-color: var(--accent); }
    .ob-input input { flex: 1; min-width: 0; min-height: 0; margin: 0; padding: 0; border: 0; background: transparent; font-size: 18px; font-weight: 700; box-shadow: none; }
    .ob-input input:focus { box-shadow: none; }
    .ob-plan { display: flex; flex-direction: column; gap: 14px; }
    .ob-card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; }
    .ob-kcal { border-radius: 18px; padding: 22px; text-align: center; }
    .ob-kcal-num { font-family: var(--font-head); font-size: 48px; font-weight: 800; color: var(--accent); line-height: 1.2; }
    .ob-tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    .ob-tile { padding: 12px 6px; text-align: center; display: flex; flex-direction: column; gap: 2px; }
    .ob-tile strong { font-size: 18px; font-weight: 800; }
    .ob-summary { padding: 14px 16px; line-height: 1.6; }
    .ob-note { margin: 0; }
    .ob-nav { display: flex; gap: 10px; margin-top: 6px; }
    .ob-back { width: 52px; min-height: 52px; flex: none; border-radius: 14px; border: 1px solid var(--border); background: var(--card); color: var(--text);
      display: grid; place-items: center; cursor: pointer; }
    .ob-next { flex: 1; min-height: 52px; border-radius: 14px; font-size: 15px; }
    @media (max-width: 700px) {
      .ob-side { border-radius: 0 0 28px 28px; padding: 24px; gap: 10px; }
      .ob-big { font-size: 48px; }
      .ob-why { font-size: 22px; }
      .ob-main { padding: 24px 18px 40px; }
      .ob-title { font-size: 24px; }
      .ob-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
  `,
})
export class OnboardingPage implements OnInit {
  protected lang = inject(LanguageService);
  protected theme = inject(ThemeService);
  private auth = inject(AuthService);
  private api = inject(ApiService);
  private router = inject(Router);

  readonly steps = STEPS;
  readonly total = QUESTION_STEPS;
  readonly maxYear = new Date().getFullYear() - 10;

  index = signal(0);
  answers = signal<Record<ChoiceStep, string[]>>({ ...DEFAULT_ANSWERS });
  body: Body = { ...DEFAULT_BODY };
  plan = signal<Plan | null>(null);
  bodyError = signal(false);
  saving = signal(false);
  saveError = signal(false);

  readonly step = computed(() => STEPS[this.index()]);
  readonly isPlan = computed(() => this.index() === PLAN_INDEX);
  readonly stepNo = computed(() => Math.min(this.index() + 1, QUESTION_STEPS));
  readonly bigNo = computed(() => String(this.index() + 1).padStart(2, '0'));

  /** Plan summary: an empty list (everything unticked) reads as "None". */
  orNone(codes: string[]): string[] {
    return codes.length ? codes : ['none'];
  }

  /** "Redo onboarding": start from what we already know (goal + health profile, if it exists). */
  ngOnInit(): void {
    this.api.goal().subscribe({
      next: (g) => {
        this.setAnswer('goal', [g.goal_type]);
        const w = Number(g.weight_kg);
        if (w > 0) this.body = { ...this.body, weight: w, target: w };
      },
      error: () => {},
    });
    this.api.healthProfile().subscribe((h) => {
      if (!h) return; // no profile yet, or the endpoint does not exist yet
      if (h.sex) this.setAnswer('sex', [h.sex]);
      if (h.activity_level) this.setAnswer('activity', [h.activity_level]);
      if (h.focus?.length) this.setAnswer('focus', h.focus);
      if (h.restrictions) this.setAnswer('restrictions', h.restrictions.length ? h.restrictions : ['none']);
      if (h.conditions_private) this.setAnswer('conditions', ['private']);
      else if (h.conditions) this.setAnswer('conditions', h.conditions.length ? h.conditions : ['none']);
      const year = Number(h.birth_date?.slice(0, 4));
      const weight = Number(h.weight_kg);
      const target = Number(h.target_weight_kg);
      this.body = {
        birthYear: year > 0 ? year : this.body.birthYear,
        height: h.height_cm || this.body.height,
        weight: weight > 0 ? weight : this.body.weight,
        target: target > 0 ? target : weight > 0 ? weight : this.body.target,
      };
    });
  }

  isOn(code: string): boolean {
    return this.answers()[this.step().id as ChoiceStep]?.includes(code) ?? false;
  }

  /** Radio: replace. Checkbox: toggle; "None" / "Prefer not to say" clear the others and back. */
  pick(code: string): void {
    const id = this.step().id as ChoiceStep;
    const cur = this.answers()[id];
    let nextValue: string[];
    if (!this.step().multi) nextValue = [code];
    else if (cur.includes(code)) nextValue = cur.filter((c) => c !== code);
    else if (EXCLUSIVE.includes(code)) nextValue = [code];
    else nextValue = cur.filter((c) => !EXCLUSIVE.includes(c)).concat(code);
    this.setAnswer(id, nextValue);
  }

  next(): void {
    if (this.step().id === 'body') {
      if (!this.bodyValid()) {
        this.bodyError.set(true);
        return;
      }
      this.bodyError.set(false);
    }
    this.goTo(this.index() + 1);
  }

  back(): void {
    // First step: leave onboarding without saving anything
    if (this.index() === 0) this.router.navigate(['/dashboard']);
    else this.goTo(this.index() - 1);
  }

  /** Skip: keep the defaults for everything not answered yet and go straight to "Your plan". */
  skip(): void {
    if (!this.bodyValid()) this.body = { ...DEFAULT_BODY };
    this.bodyError.set(false);
    this.goTo(PLAN_INDEX);
  }

  changeLanguage(code: Lang): void {
    this.lang.use(code);
    this.auth.savePreferredLanguage(code);
  }

  /** "Start tracking": the plan becomes the NutritionGoal, then the health profile (best effort). */
  finish(): void {
    const p = this.plan();
    if (!p) return;
    const a = this.answers();
    const goalType = a.goal[0] as GoalType;
    this.saving.set(true);
    this.saveError.set(false);
    this.api
      .updateGoal({
        goal_type: goalType,
        daily_calories: p.kcal,
        daily_protein: p.protein_g,
        daily_fat: p.fat_g,
        daily_carbs: p.carbs_g,
        weight_kg: String(this.body.weight),
      })
      // saveHealthProfile never fails (404 while the backend has no endpoint is ignored)
      .pipe(switchMap(() => this.api.saveHealthProfile(this.healthBody(goalType))))
      .subscribe({
        next: () => this.router.navigate(['/dashboard']),
        error: () => {
          this.saveError.set(true);
          this.saving.set(false);
        },
      });
  }

  // ---------- helpers ----------

  private setAnswer(id: ChoiceStep, value: string[]): void {
    this.answers.set({ ...this.answers(), [id]: value });
  }

  private goTo(i: number): void {
    this.saveError.set(false);
    if (i === PLAN_INDEX) this.plan.set(this.calculate());
    this.index.set(Math.max(0, Math.min(PLAN_INDEX, i)));
  }

  /** Sensible ranges, so the formula never gets nonsense (e.g. an empty field = 0). */
  private bodyValid(): boolean {
    const b = this.body;
    const inRange = (v: number, min: number, max: number) => Number.isFinite(Number(v)) && v >= min && v <= max;
    return inRange(b.birthYear, 1920, this.maxYear) && inRange(b.height, 100, 230)
      && inRange(b.weight, 30, 300) && inRange(b.target, 30, 300);
  }

  private calculate(): Plan {
    const a = this.answers();
    return calculatePlan({
      sex: a.sex[0] === 'female' ? 'female' : 'male',
      birthYear: Number(this.body.birthYear),
      heightCm: Number(this.body.height),
      weightKg: Number(this.body.weight),
      activity: (a.activity[0] ?? 'moderate') as ActivityLevel,
      goal: (a.goal[0] ?? 'keep') as GoalType,
    });
  }

  /** PUT /api/profile/health/ body (docs/UPGRADE_PLAN.md "API contract"). */
  private healthBody(goalType: GoalType): HealthProfileInput {
    const a = this.answers();
    const codes = (list: string[]) => list.filter((c) => !EXCLUSIVE.includes(c));
    return {
      sex: a.sex[0] === 'female' ? 'female' : 'male',
      birth_date: `${this.body.birthYear}-01-01`, // we ask only for the year
      height_cm: Number(this.body.height),
      weight_kg: Number(this.body.weight),
      target_weight_kg: Number(this.body.target),
      activity_level: (a.activity[0] ?? 'moderate') as ActivityLevel,
      goal_type: goalType,
      focus: a.focus,
      restrictions: codes(a.restrictions),
      conditions: codes(a.conditions),
      conditions_private: a.conditions.includes('private'),
      other_restrictions: '',
    };
  }
}
