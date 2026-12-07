import { Injectable, inject, signal } from '@angular/core';

import { ApiService } from './api.service';

/**
 * Number of unread recommendations, for the badge in the side menu.
 * There is no unread_count endpoint yet, so we count is_read === false in the normal
 * recommendations list (first page only, enough for the demo).
 * TODO (backend, Nurasyl): GET /api/recommendations/unread_count/ would make this one small call.
 */
@Injectable({ providedIn: 'root' })
export class UnreadService {
  private api = inject(ApiService);

  readonly count = signal(0);

  refresh(): void {
    this.api.recommendations().subscribe({
      next: (page) => this.count.set(page.results.filter((r) => !r.is_read).length),
      error: () => {}, // the badge is not critical
    });
  }

  clear(): void {
    this.count.set(0);
  }
}
