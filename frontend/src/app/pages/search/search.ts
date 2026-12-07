import { DatePipe } from '@angular/common';
import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { Subject, debounceTime, distinctUntilChanged, switchMap } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { GlobalSearchResult } from '../../core/models';
import { initial, tintClass } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

/** One search box over 3 entity types: dishes, my meals, nutritionists. */
@Component({
  selector: 'app-search',
  imports: [FormsModule, TranslatePipe, DatePipe, NumPipe],
  template: `
    <div class="page-head"><h1>{{ 'nav.search' | translate }}</h1></div>
    <div class="card rise">
      <label class="search-field big">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
        <span class="sr-only">{{ 'nav.search' | translate }}</span>
        <input type="search" [placeholder]="'common.searchPlaceholder' | translate" [(ngModel)]="query" (input)="input$.next(query)" />
      </label>
    </div>

    @if (result(); as r) {
      <div class="results">
        <section class="card rise">
          <div class="card-head"><h2>{{ 'nav.dishes' | translate }}</h2><span class="chip">{{ r.dishes.length }}</span></div>
          @for (d of r.dishes; track d.id) {
            <div class="tile">
              <span class="dish-initial" [class]="tint(d.id)">{{ initial(lang.localName(d)) }}</span>
              <span class="grow tile-title">{{ lang.localName(d) }}</span>
              <span class="muted small">{{ d.calories | num }} {{ 'common.kcalPer100' | translate }}</span>
            </div>
          } @empty { <p class="muted">{{ 'common.nothingFound' | translate }}</p> }
        </section>
        <section class="card rise">
          <div class="card-head"><h2>{{ 'search.myMeals' | translate }}</h2><span class="chip">{{ r.meals.length }}</span></div>
          @for (m of r.meals; track m.id) {
            <div class="tile">
              <span class="dish-initial" [class]="tint(m.dish_detail.id)">{{ initial(lang.localName(m.dish_detail)) }}</span>
              <span class="grow tile-title">{{ lang.localName(m.dish_detail) }}</span>
              <span class="muted small">{{ m.eaten_at | date: 'dd.MM.yyyy' }}</span>
            </div>
          } @empty { <p class="muted">{{ 'common.nothingFound' | translate }}</p> }
        </section>
        <section class="card rise">
          <div class="card-head"><h2>{{ 'search.nutritionists' | translate }}</h2><span class="chip">{{ r.nutritionists.length }}</span></div>
          @for (n of r.nutritionists; track n.id) {
            <div class="tile">
              @if (n.avatar) { <img class="avatar" [src]="n.avatar" alt="" width="40" height="40" /> }
              @else { <span class="avatar" style="width: 40px; height: 40px">{{ initial(n.first_name || n.username) }}</span> }
              <span class="grow"><span class="tile-title">{{ n.first_name }} {{ n.last_name }}</span> <span class="muted small">{{ n.username }}</span></span>
            </div>
          } @empty { <p class="muted">{{ 'common.nothingFound' | translate }}</p> }
        </section>
      </div>
    }
  `,
  styles: `
    .big input { font-size: 17px; padding: 12px 0; }
    .results { display: grid; gap: 18px; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-items: start; }
    .results .card { margin: 0; }
  `,
})
export class SearchPage implements OnInit {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);
  private destroyRef = inject(DestroyRef);
  private route = inject(ActivatedRoute);

  protected readonly initial = initial;
  protected readonly tint = tintClass;

  query = '';
  input$ = new Subject<string>();
  result = signal<GlobalSearchResult | null>(null);

  ngOnInit(): void {
    this.input$
      .pipe(
        debounceTime(300),
        distinctUntilChanged(),
        switchMap((q) => this.api.search(q)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((r) => this.result.set(r));

    // The top bar search opens /search?q=...: fill the box and search right away.
    // Subscribed (not a snapshot) so a new top bar search while already on this page works too.
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const q = params.get('q') ?? '';
      if (q && q !== this.query) {
        this.query = q;
        this.input$.next(q);
      }
    });
  }
}
