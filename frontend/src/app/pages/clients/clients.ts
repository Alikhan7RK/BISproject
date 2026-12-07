import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { Client } from '../../core/models';
import { initial } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

/** Nutritionist: list of my clients with today's calories vs their goal. Click -> /clients/:id */
@Component({
  selector: 'app-clients',
  imports: [TranslatePipe, RouterLink, NumPipe],
  template: `
    <div class="page-head"><h1>{{ 'nav.clients' | translate }}</h1></div>
    <div class="grid">
      @for (c of clients(); track c.id) {
        <a class="card lift client rise" [routerLink]="['/clients', c.id]">
          <div class="row" style="flex-wrap: nowrap">
            @if (c.avatar) { <img class="avatar" [src]="c.avatar" alt="" style="width: 44px; height: 44px" /> }
            @else { <span class="avatar" style="width: 44px; height: 44px">{{ initial(c.first_name || c.username) }}</span> }
            <div style="min-width: 0">
              <h3>{{ c.first_name || c.username }} {{ c.last_name }}</h3>
              <span class="muted small">{{ c.username }}</span>
            </div>
          </div>
          <div>
            <span class="muted small">{{ 'clients.today' | translate }}</span>
            <div><span class="num kcal" [class.over-text]="c.today_calories > c.daily_calories">{{ c.today_calories | num }}</span>
              <span class="muted"> / {{ c.daily_calories | num }} {{ 'common.kcal' | translate }}</span></div>
          </div>
          <div class="progress" [class.over]="c.today_calories > c.daily_calories">
            <div [style.width.%]="percent(c)"></div>
          </div>
        </a>
      } @empty {
        <p class="muted">{{ 'common.nothingFound' | translate }}</p>
      }
    </div>
  `,
  styles: `
    .client { display: flex; flex-direction: column; gap: 14px; color: inherit; text-decoration: none; }
    .client:hover { color: inherit; }
    .kcal { font-size: 24px; }
  `,
})
export class ClientsPage implements OnInit {
  private api = inject(ApiService);
  clients = signal<Client[]>([]);
  protected readonly initial = initial;

  ngOnInit(): void {
    this.api.clients().subscribe((page) => this.clients.set(page.results));
  }

  percent(c: Client): number {
    return c.daily_calories ? Math.min(100, (c.today_calories / c.daily_calories) * 100) : 0;
  }
}
