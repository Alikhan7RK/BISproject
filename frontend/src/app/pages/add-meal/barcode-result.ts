import { Component, OnDestroy, effect, inject, input, output, signal, untracked } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { Subscription } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { BarcodeProduct, Dish } from '../../core/models';
import { initial } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

/** A barcode to look up. A new object = a new lookup, even for the same code ("Find" twice). */
export interface BarcodeLookup {
  code: string;
}

/**
 * Right column of Add meal in barcode mode: looks the code up (Open Food Facts via our backend)
 * and shows the product card -> "Add" creates the dish -> `picked` (the page shows the confirm card).
 * Not found / no internet: a calm message + manual search.
 */
@Component({
  selector: 'app-barcode-result',
  imports: [TranslatePipe, NumPipe],
  template: `
    <div class="card bc rise">
      <div class="card-head">
        <h2>{{ 'barcode.product' | translate }}</h2>
        <span class="muted small">{{ 'barcode.code' | translate }}: {{ lookup().code }}</span>
      </div>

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
            <span class="muted small">{{ 'barcode.source' | translate }}</span>
          </span>
        </div>
        @if (p.calories_100g === null) {
          <div class="warn-box" role="status"><span>{{ 'barcode.noCalories' | translate }}</span></div>
        }
        <div class="row">
          @if (p.calories_100g !== null) {
            <button type="button" class="btn grow" (click)="add(p)" [disabled]="adding()">
              {{ (adding() ? 'barcode.adding' : p.matched_dish ? 'barcode.use' : 'barcode.add') | translate }}
            </button>
          } @else {
            <button type="button" class="btn grow" (click)="manual.emit()">{{ 'addMeal.chooseManuallyShort' | translate }}</button>
          }
          <button type="button" class="btn secondary" (click)="retry.emit()">{{ 'barcode.scanAgain' | translate }}</button>
        </div>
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
    .bc .card-head, .bc .warn-box { margin: 0; }
    .bc-status { display: flex; align-items: center; gap: 8px; margin: 0; }
    .bc-product { display: flex; gap: 14px; align-items: center; }
    .bc-img { position: relative; width: 84px; height: 84px; flex: none; border-radius: 16px; overflow: hidden; display: grid; place-items: center;
      background: var(--soft); color: var(--muted); font-size: 28px; font-weight: 800; }
    .bc-img img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #fff; }
    .bc-info { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .bc-info > strong { font-family: var(--font-head); font-size: 17px; overflow-wrap: anywhere; }
    .grow { flex: 1; }
  `,
})
export class BarcodeResult implements OnDestroy {
  private api = inject(ApiService);
  private lang = inject(LanguageService);
  protected readonly initial = initial;

  readonly lookup = input.required<BarcodeLookup>();
  /** The dish to log (created or found by barcode). */
  readonly picked = output<Dish>();
  /** The user wants the manual catalog search instead. */
  readonly manual = output<void>();
  /** "Scan again": the page restarts the barcode camera. */
  readonly retry = output<void>();

  status = signal<'looking' | 'found' | 'error'>('looking');
  product = signal<BarcodeProduct | null>(null);
  message = signal(''); // translation key
  adding = signal(false);
  private request?: Subscription;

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
    this.product.set(null);
    this.adding.set(false);
    this.status.set('looking');
    this.request = this.api.barcode(code).subscribe({
      next: (p) => {
        this.product.set(p);
        this.status.set('found');
      },
      error: (err) => this.showError(err?.status === 404 || err?.status === 400 ? 'barcode.notFound' : 'barcode.offline'),
    });
  }

  /** "Add": creates the dish (or uses the one we already have) and hands it to the page. */
  add(p: BarcodeProduct): void {
    if (p.matched_dish) {
      this.picked.emit(p.matched_dish);
      return;
    }
    this.adding.set(true);
    this.request = this.api.addBarcodeDish(p.code).subscribe({
      next: (dish) => {
        this.adding.set(false);
        this.picked.emit(dish);
      },
      error: (err) => {
        this.adding.set(false);
        const key = err?.status === 400 ? 'barcode.noCalories' : err?.status === 404 ? 'barcode.notFound' : 'barcode.offline';
        this.showError(key);
      },
    });
  }

  private showError(key: string): void {
    this.message.set(key);
    this.status.set('error');
  }

  ngOnDestroy(): void {
    this.request?.unsubscribe();
  }
}
