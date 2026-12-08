import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { Logo } from '../../shared/logo';

@Component({
  selector: 'app-login',
  imports: [FormsModule, RouterLink, TranslatePipe, Logo],
  template: `
    <div class="card auth-box rise">
      <app-logo [size]="48" [showName]="false" />
      <h1>{{ 'auth.loginTitle' | translate }}</h1>
      <form (ngSubmit)="submit()">
        <label>{{ 'auth.username' | translate }}
          <input name="username" [(ngModel)]="username" required autocomplete="username" />
        </label>
        <label>{{ 'auth.password' | translate }}
          <!-- the eye button switches the input between dots and plain text -->
          <span class="pw-field">
            <input name="password" [type]="showPw() ? 'text' : 'password'" [(ngModel)]="password" required autocomplete="current-password" />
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
        @if (error()) { <p class="error">{{ 'auth.loginError' | translate }}</p> }
        <button class="btn block" type="submit" [disabled]="loading()">{{ 'auth.login' | translate }}</button>
      </form>
      <p class="muted" style="margin: 18px 0 0; text-align: center">{{ 'auth.noAccount' | translate }} <a routerLink="/register">{{ 'auth.register' | translate }}</a></p>
    </div>
  `,
})
export class LoginPage {
  private auth = inject(AuthService);
  private router = inject(Router);
  private lang = inject(LanguageService);

  username = '';
  password = '';
  showPw = signal(false); // eye button: show the password as plain text
  loading = signal(false);
  error = signal(false);

  submit(): void {
    this.loading.set(true);
    this.error.set(false);
    this.auth.login(this.username, this.password).subscribe({
      next: (user) => {
        // Use the language saved in the profile (only at login, so a page refresh
        // keeps whatever the user picked in the navbar)
        this.lang.use(user.preferred_language);
        this.router.navigateByUrl(this.auth.homeUrl()); // /clients for nutritionists
      },
      error: () => {
        this.error.set(true);
        this.loading.set(false);
      },
    });
  }
}
