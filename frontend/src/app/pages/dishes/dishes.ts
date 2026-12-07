import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { Dish, DishCategory } from '../../core/models';
import { initial, tintClass } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

@Component({
  selector: 'app-dishes',
  imports: [FormsModule, TranslatePipe, NumPipe],
  template: `
    <div class="page-head"><h1>{{ 'nav.dishes' | translate }}</h1></div>
    <div class="card filters rise">
      <label class="search-field">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
        <span class="sr-only">{{ 'nav.search' | translate }}</span>
        <input type="search" [placeholder]="'common.searchPlaceholder' | translate" [(ngModel)]="query" (input)="load()" />
      </label>
      <select [(ngModel)]="category" (change)="load()" [attr.aria-label]="'dishes.allCategories' | translate">
        <option [ngValue]="undefined">{{ 'dishes.allCategories' | translate }}</option>
        @for (c of categories(); track c.id) { <option [ngValue]="c.id">{{ lang.localName(c) }}</option> }
      </select>
    </div>
    <div class="grid">
      @for (d of dishes(); track d.id) {
        <div class="card lift dish rise">
          <div class="row" style="flex-wrap: nowrap">
            @if (d.image) {
              <img class="dish-initial lg" [src]="d.image" alt="" />
            } @else {
              <span class="dish-initial lg" [class]="tint(d.id)">{{ initial(lang.localName(d)) }}</span>
            }
            <div style="min-width: 0">
              <h3>{{ lang.localName(d) }}</h3>
              <span class="chip">{{ lang.localName(d.category) }}</span>
            </div>
          </div>
          <div><span class="num kcal">{{ d.calories | num }}</span> <span class="muted">{{ 'common.kcalPer100' | translate }}</span></div>
          <div class="macros">
            <span class="chip">{{ 'nutrients.protein' | translate }} {{ d.protein | num }} {{ 'common.g' | translate }}</span>
            <span class="chip">{{ 'nutrients.fat' | translate }} {{ d.fat | num }} {{ 'common.g' | translate }}</span>
            <span class="chip">{{ 'nutrients.carbs' | translate }} {{ d.carbs | num }} {{ 'common.g' | translate }}</span>
          </div>
        </div>
      } @empty {
        <p class="muted">{{ 'common.nothingFound' | translate }}</p>
      }
    </div>
  `,
  styles: `
    .filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
    .filters .search-field { flex: 2 1 260px; }
    .filters select { flex: 1 1 180px; width: auto; margin: 0; }
    .dish { display: flex; flex-direction: column; gap: 12px; }
    .dish h3 { margin-bottom: 6px; }
    .kcal { font-size: 24px; }
    .macros { display: flex; flex-wrap: wrap; gap: 6px; }
  `,
})
export class DishesPage implements OnInit {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);

  protected readonly initial = initial;
  protected readonly tint = tintClass;

  query = '';
  category: number | undefined;
  dishes = signal<Dish[]>([]);
  categories = signal<DishCategory[]>([]);

  ngOnInit(): void {
    this.api.categories().subscribe((c) => this.categories.set(c));
    this.load();
  }

  load(): void {
    this.api.dishes(this.query, this.category).subscribe((page) => this.dishes.set(page.results));
  }
}
