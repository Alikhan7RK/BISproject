import { Injectable, computed, inject, signal } from '@angular/core';

import { ApiService } from './api.service';

/**
 * Unread counters for the badges in the side menu, the bell and the tab bar.
 * - count: unread recommendations (regular users). There is no unread_count endpoint for them yet,
 *   so we count is_read === false in the first page of the normal list (enough for the demo).
 * - messages: unread chat messages, from GET /api/chat/unread_count/ (users and nutritionists).
 */
@Injectable({ providedIn: 'root' })
export class UnreadService {
  private api = inject(ApiService);

  readonly count = signal(0);
  readonly messages = signal(0);
  readonly total = computed(() => this.count() + this.messages());

  refresh(): void {
    this.api.recommendations().subscribe({
      next: (page) => this.count.set(page.results.filter((r) => !r.is_read).length),
      error: () => {}, // the badge is not critical
    });
  }

  refreshMessages(): void {
    this.api.chatUnreadCount().subscribe({
      next: (res) => this.messages.set(res.count),
      error: () => {},
    });
  }

  clear(): void {
    this.count.set(0);
    this.messages.set(0);
  }
}
