import { DatePipe } from '@angular/common';
import {
  Component, ElementRef, OnDestroy, OnInit, afterRenderEffect, inject, input, signal, viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../core/api.service';
import { ChatMessage } from '../core/models';
import { chatTimeFormat } from '../core/ui';
import { UnreadService } from '../core/unread.service';

export const CHAT_POLL_MS = 5_000; // new messages are fetched every 5 s while the chat is on screen
const MAX_LENGTH = 1000; // same limit as Message.text in Django

/**
 * Chat with one person (a user with their nutritionist, or a nutritionist with a client).
 * <app-chat-panel [otherId]="id" />
 * - Loads the conversation once, then asks every 5 s only for messages newer than the last one
 *   (?after=<id>). The backend marks incoming messages as read when we fetch them.
 * - The polling timer is stopped in ngOnDestroy, so it only runs while the page is open.
 * - Bubbles look like the AI coach chat (.bubble / .bubble.me in styles.scss).
 */
@Component({
  selector: 'app-chat-panel',
  imports: [FormsModule, TranslatePipe, DatePipe],
  template: `
    <div class="coach-log chat-log" aria-live="polite" #logBox>
      @if (loading()) {
        <p class="muted small">{{ 'common.loading' | translate }}</p>
      } @else if (loadError()) {
        <div class="bubble err">{{ 'chat.loadError' | translate }}</div>
      } @else {
        @for (m of messages(); track m.id) {
          <div class="bubble" [class.me]="m.is_mine">
            {{ m.text }}
            <span class="chat-time">{{ m.created_at | date: timeFormat(m.created_at) }}</span>
          </div>
        } @empty {
          <p class="muted small chat-empty">{{ 'chat.empty' | translate }}</p>
        }
      }
    </div>

    <form class="coach-input chat-input" (ngSubmit)="send()">
      <label class="sr-only" [for]="inputId">{{ 'chat.placeholder' | translate }}</label>
      <!-- Enter sends, Shift+Enter makes a new line -->
      <textarea [id]="inputId" name="text" rows="1" [(ngModel)]="text" [maxlength]="maxLength"
                [placeholder]="'chat.placeholder' | translate" [title]="'chat.hint' | translate"
                (keydown.enter)="onEnter($any($event))"></textarea>
      <button class="btn icon" type="submit" [disabled]="sending() || !text.trim()" [attr.aria-label]="'chat.send' | translate">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-2-6z" /></svg>
      </button>
    </form>
    @if (sendError()) { <p class="error small">{{ 'chat.sendError' | translate }}</p> }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; }
    .chat-log { min-height: 160px; max-height: 420px; padding-right: 4px; }
    .chat-empty { margin: auto; text-align: center; }
    .chat-time { display: block; margin-top: 4px; font-size: 11px; opacity: 0.65; text-align: right; }
    .chat-input { align-items: flex-end; }
    .chat-input textarea { margin: 0; flex: 1; min-height: 44px; max-height: 120px; resize: none; border-radius: 22px; padding: 11px 16px; }
    .error { margin: 0; }
  `,
})
export class ChatPanel implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private unread = inject(UnreadService);

  /** User id of the other person (my nutritionist or my client). */
  readonly otherId = input.required<number>();

  readonly maxLength = MAX_LENGTH;
  readonly timeFormat = chatTimeFormat;
  inputId = 'chat-text';

  messages = signal<ChatMessage[]>([]);
  loading = signal(true);
  loadError = signal(false);
  sending = signal(false);
  sendError = signal(false);
  text = '';

  private timer?: ReturnType<typeof setInterval>;
  private polling = false; // a poll request is still on its way: skip the next tick
  private logBox = viewChild<ElementRef<HTMLElement>>('logBox');

  constructor() {
    // Keep the newest message visible. Runs after Angular drew the new bubbles, so scrollHeight is right.
    afterRenderEffect(() => {
      this.messages();
      this.loading();
      const box = this.logBox()?.nativeElement;
      if (box) box.scrollTop = box.scrollHeight;
    });
  }

  ngOnInit(): void {
    this.inputId = `chat-text-${this.otherId()}`;
    this.api.chatMessages(this.otherId()).subscribe({
      next: (list) => {
        this.messages.set(list);
        this.loading.set(false);
        this.unread.refreshMessages(); // the backend just marked them as read: update the badge
      },
      error: () => {
        this.loadError.set(true);
        this.loading.set(false);
      },
    });
    this.timer = setInterval(() => this.poll(), CHAT_POLL_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  /** Every 5 s: only messages newer than the last one we have. Skipped while the tab is hidden. */
  private poll(): void {
    if (this.polling || this.loading() || this.loadError() || document.hidden) return;
    this.polling = true;
    const last = this.messages().at(-1);
    this.api.chatMessages(this.otherId(), last?.id).subscribe({
      next: (list) => {
        this.add(list);
        if (list.some((m) => !m.is_mine)) this.unread.refreshMessages();
        this.polling = false;
      },
      error: () => (this.polling = false), // try again on the next tick
    });
  }

  /** Adds messages we don't have yet (a poll and my own send can return the same message). */
  private add(list: ChatMessage[]): void {
    const known = new Set(this.messages().map((m) => m.id));
    const fresh = list.filter((m) => !known.has(m.id));
    if (fresh.length) this.messages.update((all) => [...all, ...fresh].sort((a, b) => a.id - b.id));
  }

  /** Enter = send; Shift+Enter = new line; Enter while typing with an IME (composition) = nothing special. */
  onEnter(event: KeyboardEvent): void {
    if (event.shiftKey || event.isComposing) return;
    event.preventDefault();
    this.send();
  }

  send(): void {
    const text = this.text.trim();
    if (!text || this.sending()) return;
    this.sending.set(true);
    this.sendError.set(false);
    this.api.sendChatMessage(this.otherId(), text).subscribe({
      next: (msg) => {
        this.add([msg]);
        this.text = '';
        this.sending.set(false);
      },
      error: () => {
        this.sendError.set(true); // the text stays in the box, so the user can try again
        this.sending.set(false);
      },
    });
  }
}
