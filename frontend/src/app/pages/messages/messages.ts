import { DatePipe } from '@angular/common';
import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ChatThread } from '../../core/models';
import { chatTimeFormat, initial } from '../../core/ui';
import { UnreadService } from '../../core/unread.service';
import { CHAT_POLL_MS, ChatPanel } from '../../shared/chat-panel';

/**
 * /messages
 * - Regular user: the chat with their nutritionist, or a hint to choose one in Profile.
 * - Nutritionist: one row per client (newest conversation first, unread badge);
 *   a click opens the client's page, where the chat panel is (/clients/:id#chat).
 * GET /api/chat/threads/ decides who is in the list, so the page has no access rules of its own.
 */
@Component({
  selector: 'app-messages',
  imports: [RouterLink, TranslatePipe, DatePipe, ChatPanel],
  template: `
    <div class="page-head">
      <div>
        <h1>{{ 'nav.messages' | translate }}</h1>
        @if (auth.isNutritionist()) { <p class="muted">{{ 'chat.subtitle' | translate }}</p> }
      </div>
    </div>

    @if (loading()) {
      <p class="muted">{{ 'common.loading' | translate }}</p>
    } @else if (loadError()) {
      <p class="error">{{ 'chat.loadError' | translate }}</p>
    } @else if (auth.isNutritionist()) {
      <!-- Nutritionist: list of clients -->
      <section class="card rise threads">
        @for (t of threads(); track t.user.id) {
          <a class="thread" [routerLink]="['/clients', t.user.id]" fragment="chat">
            @if (t.user.avatar) { <img class="avatar" [src]="t.user.avatar" alt="" width="44" height="44" /> }
            @else { <span class="avatar">{{ initial(t.user.first_name || t.user.username) }}</span> }
            <div class="grow thread-text">
              <div class="row between nowrap">
                <strong class="ellipsis">{{ t.user.first_name || t.user.username }} {{ t.user.last_name }}</strong>
                @if (t.last_message; as m) { <span class="muted small nowrap-text">{{ m.created_at | date: timeFormat(m.created_at) }}</span> }
              </div>
              <div class="row between nowrap">
                <span class="muted small ellipsis" [class.unread-text]="t.unread > 0">
                  @if (t.last_message; as m) {
                    @if (m.is_mine) { {{ 'chat.you' | translate }}: }{{ m.text }}
                  } @else {
                    {{ 'chat.noMessages' | translate }}
                  }
                </span>
                @if (t.unread > 0) {
                  <span class="badge" [attr.aria-label]="'nav.unread' | translate: { n: t.unread }">{{ t.unread }}</span>
                }
              </div>
            </div>
          </a>
        } @empty {
          <p class="muted">{{ 'chat.noClients' | translate }}</p>
        }
      </section>
    } @else {
      <!-- Regular user: the single chat with their nutritionist -->
      @if (threads()[0]; as t) {
        <section class="card rise user-chat">
          <div class="row nowrap chat-head">
            @if (t.user.avatar) { <img class="avatar" [src]="t.user.avatar" alt="" width="44" height="44" /> }
            @else { <span class="avatar">{{ initial(t.user.first_name || t.user.username) }}</span> }
            <div>
              <strong>{{ t.user.first_name || t.user.username }} {{ t.user.last_name }}</strong>
              <div class="muted small">{{ 'chat.yourNutritionist' | translate }}</div>
            </div>
          </div>
          <app-chat-panel [otherId]="t.user.id" />
        </section>
      } @else {
        <section class="card rise hint">
          <p>{{ 'chat.noNutritionist' | translate }}</p>
          <a class="btn" routerLink="/profile">{{ 'chat.toProfile' | translate }}</a>
        </section>
      }
    }
  `,
  styles: `
    .threads { display: flex; flex-direction: column; padding: 8px; }
    .thread { display: flex; gap: 12px; align-items: center; padding: 12px; border-radius: 14px; color: inherit; text-decoration: none; }
    .thread:hover { background: var(--soft); color: inherit; }
    .thread + .thread { border-top: 1px solid var(--soft); }
    .thread .avatar { width: 44px; height: 44px; flex: none; }
    .thread-text { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .nowrap { flex-wrap: nowrap; }
    .nowrap-text { white-space: nowrap; }
    .ellipsis { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .unread-text { color: var(--text); font-weight: 600; }
    .user-chat { max-width: 760px; display: flex; flex-direction: column; gap: 14px; }
    .chat-head { gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--soft); }
    .chat-head .avatar { width: 44px; height: 44px; flex: none; }
    .hint { max-width: 560px; }
  `,
})
export class MessagesPage implements OnInit, OnDestroy {
  protected auth = inject(AuthService);
  private api = inject(ApiService);
  private unread = inject(UnreadService);

  protected readonly initial = initial;
  protected readonly timeFormat = chatTimeFormat;

  threads = signal<ChatThread[]>([]);
  loading = signal(true);
  loadError = signal(false);
  private timer?: ReturnType<typeof setInterval>;

  ngOnInit(): void {
    this.loadThreads();
    // Nutritionist: refresh the list (new messages, unread badges) every 5 s while the page is open.
    // A regular user's chat panel polls by itself.
    if (this.auth.isNutritionist()) {
      this.timer = setInterval(() => !document.hidden && this.loadThreads(), CHAT_POLL_MS);
    }
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  private loadThreads(): void {
    this.api.chatThreads().subscribe({
      next: (threads) => {
        this.threads.set(threads);
        this.loading.set(false);
        this.loadError.set(false);
        this.unread.messages.set(threads.reduce((sum, t) => sum + t.unread, 0)); // badge in the menu
      },
      error: () => {
        // keep showing the last list if a background refresh fails
        if (this.loading()) this.loadError.set(true);
        this.loading.set(false);
      },
    });
  }
}
