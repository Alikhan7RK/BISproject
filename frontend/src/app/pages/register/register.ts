import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { switchMap } from 'rxjs';

import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { Logo } from '../../shared/logo';

@Component({
  selector: 'app-register',
  imports: [FormsModule, RouterLink, TranslatePipe, Logo],
  template: `
    <div class="card auth-box rise">
      <app-logo [size]="48" [showName]="false" />
      <h1>{{ 'auth.registerTitle' | translate }}</h1>
      <form (ngSubmit)="submit()">
        <label>{{ 'auth.username' | translate }}
          <input name="username" [(ngModel)]="username" required />
        </label>
        <label>{{ 'auth.emailOptional' | translate }}
          <input name="email" type="email" [(ngModel)]="email" />
        </label>
        <label>{{ 'auth.password' | translate }}
          <!-- the eye button switches the input between dots and plain text -->
          <span class="pw-field">
            <input name="password" [type]="showPw() ? 'text' : 'password'" [(ngModel)]="password" required minlength="8" autocomplete="new-password" />
            <button type="button" class="pw-eye" [attr.aria-pressed]="showPw()" (click)="showPw.set(!showPw())"
                    [attr.aria-label]="(showPw() ? 'auth.hidePassword' : 'auth.showPassword') | translate"
                    [title]="(showPw() ? 'auth.hidePassword' : 'auth.showPassword') | translate">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
                @if (showPw()) { <path d="M4 4l16 16" /> }
              </svg>
            </button>
          </span>
        </label>
        <!-- the backend's own message, or a translated fallback -->
        @if (error()) { <p class="error">{{ error() === 'auth.registerError' ? ('auth.registerError' | translate) : error() }}</p> }
        <button class="btn block" type="submit" [disabled]="loading()">{{ 'auth.register' | translate }}</button>
      </form>
      <p class="muted" style="margin: 18px 0 0; text-align: center">{{ 'auth.haveAccount' | translate }} <a routerLink="/login">{{ 'auth.login' | translate }}</a></p>
    </div>
  `,
})
export class RegisterPage {
  private auth = inject(AuthService);
  private lang = inject(LanguageService);
  private router = inject(Router);

  username = '';
  email = '';
  password = '';
  showPw = signal(false); // eye button: show the password as plain text
  loading = signal(false);
  error = signal('');

  submit(): void {
    this.loading.set(true);
    this.error.set('');
    const data = { username: this.username, email: this.email, password: this.password, preferred_language: this.lang.current() };
    this.auth
      .register(data)
      .pipe(switchMap(() => this.auth.login(this.username, this.password)))
      .subscribe({
        next: () => this.router.navigate(['/onboarding']), // goal, body, restrictions -> personal plan
        error: (err) => {
          this.error.set(Object.values(err.error ?? {}).flat().join(' ') || 'auth.registerError');
          this.loading.set(false);
        },
      });
  }
}
