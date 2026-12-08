import { DatePipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { Client, Meal, Recommendation } from '../../core/models';
import { initial, tintClass } from '../../core/ui';
import { ChatPanel } from '../../shared/chat-panel';
import { NumPipe } from '../../shared/num.pipe';

const DAYS = 7; // how many days of meals the nutritionist sees

/** One day on the page: its meals and the total calories. */
interface DayGroup {
  date: Date;
  meals: Meal[];
  total: number;
}

/** "YYYY-MM-DD" of a date in the browser's time zone (used to group meals by day). */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/**
 * Nutritionist: one client (/clients/:id).
 * Shows the client's meals for the last 7 days grouped by day, a chat with the client
 * and a form to write a recommendation. /clients/:id#chat (from Messages) scrolls to the chat.
 * The backend returns 404 if this user is not my client.
 */
@Component({
  selector: 'app-client-detail',
  imports: [FormsModule, RouterLink, TranslatePipe, DatePipe, NumPipe, ChatPanel],
  template: `
    <a routerLink="/clients" class="btn ghost sm back">← {{ 'clients.back' | translate }}</a>

    @if (notFound()) {
      <p class="error">{{ 'clients.notFound' | translate }}</p>
    }

    @if (client(); as c) {
      <div class="page-head">
        <div>
          @if (c.avatar) { <img class="avatar" [src]="c.avatar" alt="" style="width: 52px; height: 52px" /> }
          @else { <span class="avatar" style="width: 52px; height: 52px; font-size: 20px">{{ initial(c.first_name || c.username) }}</span> }
          <h1>{{ c.first_name || c.username }} {{ c.last_name }}</h1>
        </div>
      </div>

      <div class="detail-row">
        <section class="card days rise">
          <h2>{{ 'clients.lastDays' | translate: { days: days } }}</h2>
          @for (g of groups(); track g.date.getTime()) {
            <div class="day">
              <div class="row between day-head">
                <strong>{{ g.date | date: 'dd.MM.yyyy' }}</strong>
                <!-- daily total, warm colour when above the client's goal -->
                <span [class.over-text]="g.total > c.daily_calories">
                  {{ 'clients.total' | translate }}: <strong>{{ g.total | num }}</strong> / {{ c.daily_calories | num }} {{ 'common.kcal' | translate }}
                </span>
              </div>
              @for (m of g.meals; track m.id) {
                <div class="tile">
                  <span class="dish-initial" [class]="tint(m.dish_detail.id)">{{ initial(lang.localName(m.dish_detail)) }}</span>
                  <div class="grow">
                    <div class="tile-title">{{ lang.localName(m.dish_detail) }}</div>
                    <div class="muted small">{{ 'mealType.' + m.meal_type | translate }} · {{ m.portion_grams | num }} {{ 'common.g' | translate }} · {{ m.eaten_at | date: 'HH:mm' }}</div>
                  </div>
                  <strong style="white-space: nowrap">{{ m.calories | num }} {{ 'common.kcal' | translate }}</strong>
                </div>
              } @empty {
                <p class="muted small" style="margin: 4px 0">{{ 'clients.noMealsDay' | translate }}</p>
              }
            </div>
          }
        </section>

        <div class="side-col">
          <section id="chat" class="card rise chat-card">
            <h2>{{ 'chat.title' | translate }}</h2>
            <app-chat-panel [otherId]="c.id" />
          </section>

          <section class="card rise">
            <h2>{{ 'clients.writeRec' | translate }}</h2>
            <label>{{ 'clients.recTitle' | translate }}
              <input [(ngModel)]="title" maxlength="200" />
            </label>
            <label>{{ 'clients.recText' | translate }}
              <textarea [(ngModel)]="text" rows="4"></textarea>
            </label>
            <button class="btn" type="button" (click)="send()" [disabled]="sending() || !title.trim() || !text.trim()">
              {{ 'clients.send' | translate }}
            </button>
            @if (sent()) { <p class="success">{{ 'clients.sent' | translate }}</p> }
            @if (sendError()) { <p class="error">{{ 'clients.sendError' | translate }}</p> }
          </section>

          <section class="card rise">
            <h2>{{ 'clients.recList' | translate }}</h2>
            @for (r of recommendations(); track r.id) {
              <div class="rec">
                <div class="row between">
                  <strong>{{ r.title }}</strong>
                  <span class="chip" [class.accent]="r.is_read">{{ (r.is_read ? 'clients.read' : 'clients.unread') | translate }}</span>
                </div>
                <span class="muted small">{{ r.created_at | date: 'dd.MM.yyyy' }}</span>
                <p style="margin: 4px 0 0; white-space: pre-line">{{ r.text }}</p>
              </div>
            } @empty {
              <p class="muted">{{ 'common.nothingFound' | translate }}</p>
            }
          </section>
        </div>
      </div>
    }
  `,
  styles: `
    .back { margin-bottom: 12px; }
    .detail-row { display: flex; flex-wrap: wrap; gap: 18px; align-items: flex-start; }
    .detail-row .card { margin: 0; }
    .days { flex: 3 1 420px; min-width: 0; }
    .side-col { flex: 2 1 300px; min-width: 0; display: flex; flex-direction: column; gap: 18px; }
    .day { margin-bottom: 16px; display: flex; flex-direction: column; gap: 8px; }
    .day-head { padding-bottom: 6px; border-bottom: 1px solid var(--soft); }
    .tile + .tile { margin-top: 0; }
    .rec { padding: 10px 0; border-bottom: 1px solid var(--soft); }
    .rec:last-child { border-bottom: 0; }
    .chat-card { scroll-margin-top: 90px; }
  `,
})
export class ClientDetailPage implements OnInit {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);
  private route = inject(ActivatedRoute);

  readonly days = DAYS;
  protected readonly initial = initial;
  protected readonly tint = tintClass;
  private clientId = Number(this.route.snapshot.paramMap.get('id'));

  client = signal<Client | null>(null);
  notFound = signal(false);
  meals = signal<Meal[]>([]);
  recommendations = signal<Recommendation[]>([]);

  // Form state
  title = '';
  text = '';
  sending = signal(false);
  sent = signal(false);
  sendError = signal(false);

  /** Meals grouped by day: one group for EVERY day of the period (empty days too), newest first. */
  groups = computed<DayGroup[]>(() => {
    const groups: DayGroup[] = [];
    const byKey = new Map<string, DayGroup>();
    for (let i = 0; i < DAYS; i++) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const group = { date, meals: [], total: 0 };
      groups.push(group);
      byKey.set(dayKey(date), group);
    }
    for (const meal of this.meals()) {
      const group = byKey.get(dayKey(new Date(meal.eaten_at)));
      if (group) {
        group.meals.push(meal);
        group.total += meal.calories;
      }
    }
    return groups;
  });

  ngOnInit(): void {
    this.api.client(this.clientId).subscribe({
      next: (c) => {
        this.client.set(c);
        // The router's anchor scrolling ran before the chat card existed (it appears after this
        // request), so scroll to it ourselves once Angular has drawn it.
        if (this.route.snapshot.fragment === 'chat') {
          setTimeout(() => document.getElementById('chat')?.scrollIntoView({ behavior: 'smooth' }));
        }
      },
      error: () => this.notFound.set(true), // 404: not my client (or no such user)
    });
    this.api.clientMeals(this.clientId, DAYS).subscribe((meals) => this.meals.set(meals));
    this.api.recommendations(this.clientId).subscribe((page) => this.recommendations.set(page.results));
  }

  send(): void {
    this.sending.set(true);
    this.sent.set(false);
    this.sendError.set(false);
    this.api.createRecommendation({ client: this.clientId, title: this.title.trim(), text: this.text.trim() })
      .subscribe({
        next: (rec) => {
          this.recommendations.update((list) => [rec, ...list]); // newest on top
          this.title = '';
          this.text = '';
          this.sent.set(true);
          this.sending.set(false);
        },
        error: () => {
          this.sendError.set(true);
          this.sending.set(false);
        },
      });
  }
}
