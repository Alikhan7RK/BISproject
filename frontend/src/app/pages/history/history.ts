import { DatePipe } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { Meal } from '../../core/models';
import { initial, tintClass } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

// TODO: date filter, weekly chart, pagination
@Component({
  selector: 'app-history',
  imports: [TranslatePipe, DatePipe, NumPipe],
  template: `
    <div class="page-head"><h1>{{ 'nav.history' | translate }}</h1></div>
    <div class="card rise">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{{ 'history.date' | translate }}</th>
              <th>{{ 'history.dish' | translate }}</th>
              <th>{{ 'addMeal.mealType' | translate }}</th>
              <th>{{ 'addMeal.portion' | translate }}</th>
              <th>{{ 'common.kcal' | translate }}</th>
              <th>{{ 'history.ai' | translate }}</th>
              <th><span class="sr-only">{{ 'common.delete' | translate }}</span></th>
            </tr>
          </thead>
          <tbody>
            @for (m of meals(); track m.id) {
              <tr>
                <td class="muted">{{ m.eaten_at | date: 'dd.MM.yyyy HH:mm' }}</td>
                <td>
                  <span class="row" style="gap: 10px; flex-wrap: nowrap">
                    <span class="dish-initial sm" [class]="tint(m.dish_detail.id)">{{ initial(lang.localName(m.dish_detail)) }}</span>
                    <strong>{{ lang.localName(m.dish_detail) }}</strong>
                  </span>
                </td>
                <td><span class="chip">{{ 'mealType.' + m.meal_type | translate }}</span></td>
                <td>{{ m.portion_grams | num }} {{ 'common.g' | translate }}</td>
                <td class="num">{{ m.calories | num }}</td>
                <td>
                  @if (m.ai_confidence != null) { <span class="chip accent">{{ m.ai_confidence * 100 | num }}%</span> }
                  @else { <span class="muted">—</span> }
                </td>
                <td style="text-align: right">
                  <button class="btn danger sm" type="button" (click)="remove(m)">{{ 'common.delete' | translate }}</button>
                </td>
              </tr>
            } @empty {
              <tr><td colspan="7" class="muted">{{ 'common.nothingFound' | translate }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
  styles: `
    .dish-initial.sm { width: 34px; height: 34px; border-radius: 10px; font-size: 14px; }
    .num { font-size: 16px; }
  `,
})
export class HistoryPage implements OnInit {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);
  meals = signal<Meal[]>([]);
  protected readonly initial = initial;
  protected readonly tint = tintClass;

  ngOnInit(): void {
    this.api.meals().subscribe((page) => this.meals.set(page.results));
  }

  remove(meal: Meal): void {
    this.api.deleteMeal(meal.id).subscribe(() => this.meals.update((list) => list.filter((m) => m.id !== meal.id)));
  }
}
