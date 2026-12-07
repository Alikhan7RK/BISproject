import { DatePipe } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { Recommendation } from '../../core/models';
import { initial } from '../../core/ui';
import { UnreadService } from '../../core/unread.service';

// TODO: "AI advice" button that calls an LLM endpoint for meal advice
@Component({
  selector: 'app-recommendations',
  imports: [TranslatePipe, DatePipe],
  template: `
    <div class="page-head"><h1>{{ 'nav.recommendations' | translate }}</h1></div>
    <div class="stack">
      @for (r of items(); track r.id) {
        <article class="card rec rise" [class.read]="r.is_read">
          <span class="avatar" style="width: 42px; height: 42px">{{ initial(auth.isNutritionist() ? r.client_name : r.nutritionist_name) }}</span>
          <div class="body">
            <div class="row" style="gap: 8px">
              @if (!r.is_read) { <span class="dot"></span> }
              <h3>{{ r.title }}</h3>
            </div>
            <p class="text">{{ r.text }}</p>
            <div class="row between">
              <span class="muted small">{{ auth.isNutritionist() ? r.client_name : r.nutritionist_name }} · {{ r.created_at | date: 'dd.MM.yyyy' }}</span>
              @if (!r.is_read && !auth.isNutritionist()) {
                <button class="btn secondary sm" type="button" (click)="markRead(r)">{{ 'recommendations.markRead' | translate }}</button>
              }
            </div>
          </div>
        </article>
      } @empty {
        <p class="muted">{{ 'common.nothingFound' | translate }}</p>
      }
    </div>
  `,
  styles: `
    .rec { display: flex; gap: 14px; align-items: flex-start; }
    .rec.read { opacity: 0.75; }
    .body { flex: 1; min-width: 0; }
    .text { margin: 6px 0 10px; line-height: 1.5; white-space: pre-line; }
  `,
})
export class RecommendationsPage implements OnInit {
  protected auth = inject(AuthService);
  private api = inject(ApiService);
  private unread = inject(UnreadService);
  protected readonly initial = initial;
  items = signal<Recommendation[]>([]);

  ngOnInit(): void {
    this.api.recommendations().subscribe((page) => this.items.set(page.results));
  }

  markRead(r: Recommendation): void {
    this.api.markRecommendationRead(r.id).subscribe((updated) => {
      this.items.update((list) => list.map((x) => (x.id === updated.id ? updated : x)));
      this.unread.refresh(); // update the badge in the side menu
    });
  }
}
