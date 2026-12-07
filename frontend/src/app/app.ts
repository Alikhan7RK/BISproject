import { NgTemplateOutlet } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { filter } from 'rxjs';

import { AuthService } from './core/auth.service';
import { LanguageService } from './core/language.service';
import { Lang } from './core/models';
import { ThemeService } from './core/theme.service';
import { initial } from './core/ui';
import { UnreadService } from './core/unread.service';
import { Logo } from './shared/logo';

/** One link in the side menu. */
interface NavItem {
  link: string;
  key: string; // translation key
  badge?: boolean; // show the unread recommendations badge
}

// The menu depends on the role (the routes are protected by guards as well)
const USER_NAV: NavItem[] = [
  { link: '/dashboard', key: 'nav.dashboard' },
  { link: '/add-meal', key: 'nav.addMeal' },
  { link: '/analytics', key: 'nav.analytics' },
  { link: '/history', key: 'nav.history' },
  { link: '/dishes', key: 'nav.dishes' },
  { link: '/recommendations', key: 'nav.recommendations', badge: true },
  { link: '/search', key: 'nav.search' },
];
const NUTRITIONIST_NAV: NavItem[] = [
  { link: '/clients', key: 'nav.clients' },
  { link: '/recommendations', key: 'nav.recommendations' },
  { link: '/dishes', key: 'nav.dishes' },
  { link: '/search', key: 'nav.search' },
];

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, NgTemplateOutlet, TranslatePipe, Logo],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit {
  protected auth = inject(AuthService);
  protected lang = inject(LanguageService);
  protected theme = inject(ThemeService);
  protected unread = inject(UnreadService);
  private router = inject(Router);

  protected readonly initial = initial;
  readonly nav = computed(() => (this.auth.isNutritionist() ? NUTRITIONIST_NAV : USER_NAV));
  /** Regular users get the bottom tab bar on narrow screens (nutritionists keep the menu panel). */
  readonly tabs = computed(() => this.auth.isLoggedIn() && !this.auth.isNutritionist());
  /** Phone layout: the menu panel under the top bar is open. */
  readonly menuOpen = signal(false);

  constructor() {
    this.router.events
      .pipe(filter((e) => e instanceof NavigationEnd), takeUntilDestroyed())
      .subscribe(() => {
        this.menuOpen.set(false); // close the phone menu after choosing a page
        // Badge only for regular users (nutritionists write the recommendations)
        if (this.auth.isLoggedIn() && !this.auth.isNutritionist()) this.unread.refresh();
        else this.unread.clear();
      });
  }

  ngOnInit(): void {
    this.lang.init();
  }

  /** Language buttons in the menu: switch now and remember it in the profile. */
  changeLanguage(code: Lang): void {
    this.lang.use(code);
    this.auth.savePreferredLanguage(code);
  }
}
