import { Component, OnDestroy, effect, inject, input, output, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { Subscription } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { BarcodeProduct, Dish, LabelReading } from '../../core/models';
import { initial } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

/** A barcode to look up. A new object = a new lookup, even for the same code ("Find" twice). */
export interface BarcodeLookup {
  code: string;
}

// Limits of the "Add this product" form (the backend checks the same: ManualProductInput)
const MAX_KCAL = 900;
const MAX_GRAMS = 100; // protein / fat / carbs per 100 g, and their sum
const MAX_PORTION = 2000;
const DEFAULT_PORTION = 100;

/** The "Add this product" form. null = empty field. */
interface ProductForm {
  name: string;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  portion: number | null;
}

/**
 * Right column of Add meal in barcode mode:
 * - looks the code up (our catalog first, then Open Food Facts) and shows the product card;
 * - always shows the read number with "Edit number", so a wrong digit can be fixed;
 * - unknown product: "Add this product" (a form) or "Read the label with AI" (Gemini fills the form);
 * - the dish (found, added or typed in) goes to the page via `picked` -> the normal confirm + save.
 */
@Component({
  selector: 'app-barcode-result',
  imports: [FormsModule, NgTemplateOutlet, TranslatePipe, NumPipe],
  template: `
    <div class="card bc rise">
      <div class="card-head">
        <h2>{{ (status() === 'notFound' ? 'barcode.unknownTitle' : 'barcode.product') | translate }}</h2>
      </div>

      <!-- The number we read, always editable: one wrong digit = another product -->
      <form class="bc-edit" (ngSubmit)="searchAgain()">
        <label class="bc-edit-label">{{ 'barcode.editNumber' | translate }}
          <input name="code" inputmode="numeric" autocomplete="off" maxlength="20" [(ngModel)]="editCode" (ngModelChange)="editError.set('')" />
        </label>
        <button class="btn secondary" type="submit">{{ 'barcode.searchAgain' | translate }}</button>
      </form>
      @if (editError()) { <p class="error small bc-msg" role="alert">{{ editError() | translate }}</p> }

      @if (status() === 'looking') {
        <p class="muted small bc-status" role="status"><span class="pulse" aria-hidden="true"></span>{{ 'barcode.looking' | translate }}</p>
      }

      @if (status() === 'found' && product(); as p) {
        <div class="bc-product">
          <span class="bc-img">
            {{ initial(name(p)) }}
            @if (p.image_url) { <img [src]="p.image_url" alt="" referrerpolicy="no-referrer" (error)="$any($event.target).style.display = 'none'" /> }
          </span>
          <span class="bc-info">
            <strong>{{ name(p) }}</strong>
            @if (p.brand) { <span class="muted small">{{ p.brand }}</span> }
            @if (p.calories_100g !== null) {
              <span><strong>{{ p.calories_100g | num }}</strong> {{ 'common.kcalPer100' | translate }}</span>
            } @else {
              <span class="muted small">{{ 'barcode.noCaloriesShort' | translate }}</span>
            }
            <span class="pcf small">
              <span><i style="background: var(--saffron)"></i>{{ 'addMeal.p' | translate }} {{ p.protein_100g === null ? '–' : (p.protein_100g | num: 1) }}</span>
              <span><i style="background: var(--rose)"></i>{{ 'addMeal.f' | translate }} {{ p.fat_100g === null ? '–' : (p.fat_100g | num: 1) }}</span>
              <span><i style="background: var(--mint)"></i>{{ 'addMeal.c' | translate }} {{ p.carbs_100g === null ? '–' : (p.carbs_100g | num: 1) }} {{ 'common.g' | translate }}</span>
            </span>
            <span class="muted small">{{ (p.source === 'db' ? 'barcode.sourceDb' : 'barcode.source') | translate }}</span>
          </span>
        </div>
        @if (p.calories_100g !== null) {
          <div class="row">
            <button type="button" class="btn grow" (click)="add(p)" [disabled]="busy()">
              {{ (busy() ? 'barcode.adding' : p.matched_dish ? 'barcode.use' : 'barcode.add') | translate }}
            </button>
            <button type="button" class="btn secondary" (click)="retry.emit()">{{ 'barcode.scanAgain' | translate }}</button>
          </div>
        } @else if (!formOpen()) {
          <!-- Open Food Facts knows the name but not the calories: the user types them from the label -->
          <div class="warn-box" role="status"><span>{{ 'barcode.noCalories' | translate }}</span></div>
          <ng-container *ngTemplateOutlet="unknownButtons" />
        }
      }

      @if (status() === 'notFound' && !formOpen()) {
        <p class="bc-msg">{{ 'barcode.unknownText' | translate }}</p>
        <ng-container *ngTemplateOutlet="unknownButtons" />
      }

      <ng-template #unknownButtons>
        <div class="row">
          <button type="button" class="btn grow" (click)="openForm()">{{ 'barcode.addProduct' | translate }}</button>
          <label class="btn secondary grow file-label">
            <input class="file-input" type="file" accept="image/*" (change)="onLabelFile($event)" />
            {{ 'barcode.readLabel' | translate }}
          </label>
        </div>
        <div class="row">
          <button type="button" class="link-btn small" (click)="manual.emit()">{{ 'addMeal.chooseManuallyShort' | translate }}</button>
          <button type="button" class="link-btn small" (click)="retry.emit()">{{ 'barcode.scanAgain' | translate }}</button>
        </div>
      </ng-template>

      <!-- "Add this product": values per 100 g from the label (typed, or read by Gemini and checked) -->
      @if (formOpen()) {
        <form class="bc-form" (ngSubmit)="saveProduct()">
          @if (reading()) {
            <p class="muted small bc-status" role="status"><span class="pulse" aria-hidden="true"></span>{{ 'barcode.readingLabel' | translate }}</p>
          }
          @if (aiNote()) { <div class="warn-box" role="status"><span>{{ aiNote() | translate }}</span></div> }
          <p class="muted small bc-msg">{{ 'barcode.per100' | translate }} · {{ 'barcode.code' | translate }}: {{ lookup().code }}</p>
          <label>{{ 'barcode.fieldName' | translate }}<input name="name" maxlength="150" required [(ngModel)]="form.name" /></label>
          <div class="bc-grid">
            <label>{{ 'common.kcal' | translate }}<input name="kcal" type="number" min="0" [max]="maxKcal" step="any" inputmode="decimal" [(ngModel)]="form.kcal" /></label>
            <label>{{ 'nutrients.protein' | translate }}, {{ 'common.g' | translate }}<input name="protein" type="number" min="0" [max]="maxGrams" step="any" inputmode="decimal" [(ngModel)]="form.protein" /></label>
            <label>{{ 'nutrients.fat' | translate }}, {{ 'common.g' | translate }}<input name="fat" type="number" min="0" [max]="maxGrams" step="any" inputmode="decimal" [(ngModel)]="form.fat" /></label>
            <label>{{ 'nutrients.carbs' | translate }}, {{ 'common.g' | translate }}<input name="carbs" type="number" min="0" [max]="maxGrams" step="any" inputmode="decimal" [(ngModel)]="form.carbs" /></label>
            <label>{{ 'barcode.fieldPortion' | translate }}<input name="portion" type="number" min="1" [max]="maxPortion" step="1" inputmode="numeric" [(ngModel)]="form.portion" /></label>
          </div>
          @if (formError()) { <p class="error small bc-msg" role="alert">{{ formError() | translate }}</p> }
          <div class="row">
            <button class="btn grow" type="submit" [disabled]="busy() || reading()">{{ (busy() ? 'barcode.adding' : 'barcode.saveProduct') | translate }}</button>
            <label class="btn secondary grow file-label" [class.disabled]="reading()">
              <input class="file-input" type="file" accept="image/*" [disabled]="reading()" (change)="onLabelFile($event)" />
              {{ 'barcode.readLabel' | translate }}
            </label>
          </div>
          <button type="button" class="link-btn small" (click)="formOpen.set(false)">{{ 'common.cancel' | translate }}</button>
        </form>
      }

      @if (status() === 'error') {
        <div class="warn-box" role="alert"><span>{{ message() | translate }}</span></div>
        <div class="row">
          <button type="button" class="btn grow" (click)="manual.emit()">{{ 'addMeal.chooseManuallyShort' | translate }}</button>
          <button type="button" class="btn secondary" (click)="retry.emit()">{{ 'barcode.scanAgain' | translate }}</button>
        </div>
      }
    </div>
  `,
  styles: `
    .bc { margin: 0; display: flex; flex-direction: column; gap: 12px; }
    .bc .card-head, .bc .warn-box, .bc label { margin: 0; }
    .bc-msg, .bc-status { margin: 0; }
    .bc-status { display: flex; align-items: center; gap: 8px; }
    .bc-edit { display: flex; gap: 8px; align-items: flex-end; }
    .bc-edit-label { flex: 1; min-width: 0; }
    .bc-product { display: flex; gap: 14px; align-items: center; }
    .bc-img { position: relative; width: 84px; height: 84px; flex: none; border-radius: 16px; overflow: hidden; display: grid; place-items: center;
      background: var(--soft); color: var(--muted); font-size: 28px; font-weight: 800; }
    .bc-img img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #fff; }
    .bc-info { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .bc-info > strong { font-family: var(--font-head); font-size: 17px; overflow-wrap: anywhere; }
    .bc-form { display: flex; flex-direction: column; gap: 12px; }
    .bc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }
    .grow { flex: 1; }
    .file-label { color: var(--text); font-size: 14px; }
    .file-label.disabled { opacity: 0.5; pointer-events: none; }
    .link-btn { border: 0; background: none; padding: 6px; color: var(--muted); font: inherit; text-decoration: underline; cursor: pointer; }
  `,
})
export class BarcodeResult implements OnDestroy {
  private api = inject(ApiService);
  private lang = inject(LanguageService);
  protected readonly initial = initial;
  protected readonly maxKcal = MAX_KCAL;
  protected readonly maxGrams = MAX_GRAMS;
  protected readonly maxPortion = MAX_PORTION;

  readonly lookup = input.required<BarcodeLookup>();
  /** The page's search for a corrected number: returns an error translation key, or '' when it started. */
  readonly search = input<(raw: string) => string>();
  /** The dish to log (created or found by barcode). */
  readonly picked = output<Dish>();
  /** The user wants the manual catalog search instead. */
  readonly manual = output<void>();
  /** "Scan again": the page restarts the barcode camera. */
  readonly retry = output<void>();

  status = signal<'looking' | 'found' | 'notFound' | 'error'>('looking');
  product = signal<BarcodeProduct | null>(null);
  message = signal(''); // translation key of the error box
  busy = signal(false); // saving the dish
  editCode = '';
  editError = signal('');

  // "Add this product" form + "Read the label with AI"
  formOpen = signal(false);
  form: ProductForm = emptyForm();
  formError = signal('');
  reading = signal(false); // Gemini is reading the label
  aiNote = signal(''); // what happened with the AI reading (translation key)
  private request?: Subscription;
  private labelRequest?: Subscription;

  constructor() {
    // Every new lookup object starts a new request (the old one is cancelled)
    effect(() => {
      const { code } = this.lookup();
      untracked(() => this.load(code));
    });
  }

  /** Product name in the selected language (OFF often has only one name). */
  name(p: BarcodeProduct): string {
    return this.lang.localName({ name_en: p.name, name_ru: p.name_ru, name_kk: p.name_kk });
  }

  private load(code: string): void {
    this.request?.unsubscribe();
    this.labelRequest?.unsubscribe();
    this.product.set(null);
    this.busy.set(false);
    this.reading.set(false);
    this.formOpen.set(false);
    this.form = emptyForm();
    this.formError.set('');
    this.aiNote.set('');
    this.editCode = code;
    this.editError.set('');
    this.status.set('looking');
    this.request = this.api.barcode(code).subscribe({
      next: (p) => {
        this.product.set(p);
        this.status.set('found');
      },
      // 404 = nobody knows it: offer "Add this product" / "Read the label with AI"
      error: (err) => (err?.status === 404 ? this.status.set('notFound') : this.showError('barcode.offline')),
    });
  }

  /** "Search again" with the edited number (the page checks it and starts a new lookup). */
  searchAgain(): void {
    this.editError.set(this.search()?.(this.editCode) ?? '');
  }

  /** "Add": creates the dish from Open Food Facts (or uses ours) and hands it to the page. */
  add(p: BarcodeProduct): void {
    if (p.matched_dish) {
      this.picked.emit(p.matched_dish);
      return;
    }
    this.busy.set(true);
    this.request = this.api.addBarcodeDish(p.code).subscribe({
      next: (dish) => {
        this.busy.set(false);
        this.picked.emit(dish);
      },
      error: (err) => {
        this.busy.set(false);
        if (err?.status === 400) {
          this.openForm(); // OFF has no calories after all: let the user type them
        } else {
          this.showError(err?.status === 404 ? 'barcode.notFound' : 'barcode.offline');
        }
      },
    });
  }

  /** Opens "Add this product"; a name Open Food Facts already knows is filled in. */
  openForm(): void {
    if (!this.formOpen()) {
      const p = this.product();
      if (p && !this.form.name) this.form.name = this.name(p);
      if (p?.serving_g && this.form.portion === DEFAULT_PORTION) this.form.portion = p.serving_g;
    }
    this.formOpen.set(true);
  }

  /** A photo of the nutrition label -> Gemini -> the form is filled; the user checks and saves. */
  onLabelFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // the same photo can be chosen again
    if (!file) return;
    this.openForm();
    this.reading.set(true);
    this.aiNote.set('');
    this.formError.set('');
    this.labelRequest?.unsubscribe();
    this.labelRequest = this.api.aiLabel(file).subscribe({
      next: (r) => {
        this.fillFromLabel(r);
        this.reading.set(false);
        this.aiNote.set(r.per === '100ml' ? 'barcode.aiFilledMl' : 'barcode.aiFilled');
      },
      error: (err) => {
        this.reading.set(false);
        // the form stays open: the user types the numbers
        this.aiNote.set(err?.status === 422 ? 'barcode.notLabel' : 'barcode.aiBusy');
      },
    });
  }

  private fillFromLabel(r: LabelReading): void {
    this.form = {
      ...this.form,
      name: this.form.name || r.name || '',
      kcal: r.kcal,
      protein: r.protein,
      fat: r.fat,
      carbs: r.carbs,
    };
  }

  /** Checks the form like the backend does, then creates the dish and goes to confirm + save. */
  saveProduct(): void {
    const f = this.form;
    const name = f.name.trim();
    const grams = [f.protein, f.fat, f.carbs].map((v) => v ?? 0);
    const problem = !name
      ? 'barcode.errName'
      : !inRange(f.kcal, 0, MAX_KCAL)
        ? 'barcode.errKcal'
        : !grams.every((g) => inRange(g, 0, MAX_GRAMS))
          ? 'barcode.errGrams'
          : grams.reduce((a, b) => a + b, 0) > MAX_GRAMS
            ? 'barcode.errSum'
            : !inRange(f.portion, 1, MAX_PORTION)
              ? 'barcode.errPortion'
              : '';
    this.formError.set(problem);
    if (problem) return;

    this.busy.set(true);
    this.request = this.api
      .addManualBarcodeDish({
        code: this.lookup().code,
        name,
        calories_100g: f.kcal!,
        protein_100g: grams[0],
        fat_100g: grams[1],
        carbs_100g: grams[2],
        default_portion_grams: Math.round(f.portion!),
      })
      .subscribe({
        next: (dish) => {
          this.busy.set(false);
          this.picked.emit(dish);
        },
        error: (err) => {
          this.busy.set(false);
          this.formError.set(err?.status === 400 ? 'barcode.errInvalid' : 'barcode.saveFailed');
        },
      });
  }

  private showError(key: string): void {
    this.message.set(key);
    this.status.set('error');
  }

  ngOnDestroy(): void {
    this.request?.unsubscribe();
    this.labelRequest?.unsubscribe();
  }
}

function emptyForm(): ProductForm {
  return { name: '', kcal: null, protein: null, fat: null, carbs: null, portion: DEFAULT_PORTION };
}

/** A typed number in min..max (empty or NaN = not in range). */
function inRange(value: number | null, min: number, max: number): boolean {
  return value !== null && Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max;
}
