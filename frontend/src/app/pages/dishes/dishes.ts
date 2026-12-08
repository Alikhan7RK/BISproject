import { Component, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { Dish, DishCategory } from '../../core/models';
import { initial, tintClass } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

const SEARCH_DELAY_MS = 250; // wait until the user stops typing before asking the server

/**
 * Dish catalog: recipe-style cards (photo on top, name, kcal, arrow), a search box and category
 * chips. Loads ALL matching dishes (the API pages them by 20; ApiService.allDishes reads every page).
 */
@Component({
  selector: 'app-dishes',
  imports: [FormsModule, RouterLink, TranslatePipe, NumPipe],
  template: `
    <div class="page-head">
      <h1>{{ 'nav.dishes' | translate }}</h1>
      @if (!loading()) { <span class="muted">{{ 'dishes.count' | translate: { n: dishes().length } }}</span> }
    </div>

    <label class="search-field rise">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
      <span class="sr-only">{{ 'nav.search' | translate }}</span>
      <input type="search" [placeholder]="'common.searchPlaceholder' | translate" [(ngModel)]="query" (ngModelChange)="reload()" />
    </label>

    <!-- Category filter: chips wrap onto new lines, long names are cut with "…" -->
    <div class="chip-row cats rise" role="group" [attr.aria-label]="'dishes.allCategories' | translate">
      <button type="button" class="chip" [class.active]="category() === undefined" [attr.aria-pressed]="category() === undefined" (click)="setCategory(undefined)">
        {{ 'dishes.allCategories' | translate }}
      </button>
      @for (c of categories(); track c.id) {
        <button type="button" class="chip" [class.active]="category() === c.id" [attr.aria-pressed]="category() === c.id"
                [title]="lang.localName(c)" (click)="setCategory(c.id)">{{ lang.localName(c) }}</button>
      }
    </div>

    @if (loading() && !dishes().length) {
      <p class="muted">{{ 'common.loading' | translate }}</p>
    } @else {
      <div class="dish-grid">
        @for (d of dishes(); track d.id) {
          <article class="card dish lift">
            <div class="photo dish-photo" [class]="tint(d.id)">
              {{ initial(lang.localName(d)) }}
              @if (d.image) { <img [src]="d.image" alt="" loading="lazy" (error)="$any($event.target).style.display = 'none'" /> }
            </div>
            <div class="dish-body">
              <span class="chip clip" [title]="lang.localName(d.category)">{{ lang.localName(d.category) }}</span>
              <h3 class="dish-name" [title]="lang.localName(d)">{{ lang.localName(d) }}</h3>
              <div class="row between dish-foot">
                <div class="kcal-line">
                  <span class="num kcal">{{ d.calories | num }}</span>
                  <span class="muted small">{{ 'common.kcalPer100' | translate }}</span>
                </div>
                <!-- Regular users: log this dish right away (Add meal opens with it chosen) -->
                @if (!auth.isNutritionist()) {
                  <a class="arrow-btn" routerLink="/add-meal" [queryParams]="{ dish: d.id }"
                     [attr.aria-label]="'dishes.logDish' | translate: { name: lang.localName(d) }" [title]="'dishes.logDish' | translate: { name: lang.localName(d) }">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                  </a>
                }
              </div>
              <div class="pcf small muted">
                <span>{{ 'nutrients.protein' | translate }} {{ d.protein | num }}</span>
                <span>{{ 'nutrients.fat' | translate }} {{ d.fat | num }}</span>
                <span>{{ 'nutrients.carbs' | translate }} {{ d.carbs | num }} {{ 'common.g' | translate }}</span>
              </div>
            </div>
          </article>
        } @empty {
          <p class="muted">{{ 'common.nothingFound' | translate }}</p>
        }
      </div>
    }
  `,
  styles: `
    .search-field { margin-bottom: 14px; }
    .cats { margin-bottom: 22px; }
    .dish-grid { display: grid; gap: 20px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
    .dish { margin: 0; padding: 10px 10px 16px; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .dish-photo { aspect-ratio: 4 / 3; font-size: 44px; }
    .dish-body { padding: 0 6px; display: flex; flex-direction: column; gap: 8px; min-width: 0; align-items: flex-start; }
    .dish-name { width: 100%; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dish-foot { width: 100%; flex-wrap: nowrap; }
    .kcal-line { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
    .kcal { font-size: 22px; }
    .pcf { display: flex; flex-wrap: wrap; gap: 4px 10px; }
  `,
})
export class DishesPage implements OnInit {
  protected lang = inject(LanguageService);
  protected auth = inject(AuthService);
  private api = inject(ApiService);

  protected readonly initial = initial;
  protected readonly tint = tintClass;

  query = '';
  category = signal<number | undefined>(undefined);
  dishes = signal<Dish[]>([]);
  categories = signal<DishCategory[]>([]);
  loading = signal(true);

  /** Every search/filter change goes through here; switchMap drops answers to older requests. */
  private changes = new Subject<number>();

  constructor() {
    this.changes
      .pipe(
        debounceTime(SEARCH_DELAY_MS),
        // catchError inside: one failed request must not stop the search for good
        switchMap(() => this.api.allDishes(this.query, this.category()).pipe(catchError(() => of([] as Dish[])))),
        takeUntilDestroyed(),
      )
      .subscribe((list) => {
        this.dishes.set(list);
        this.loading.set(false);
      });
  }

  ngOnInit(): void {
    this.api.categories().subscribe((c) => this.categories.set(c));
    this.reload();
  }

  setCategory(id: number | undefined): void {
    this.category.set(id);
    this.reload();
  }

  reload(): void {
    this.loading.set(true);
    this.changes.next(0);
  }
}
