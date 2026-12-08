import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, HostListener, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { filter, interval } from 'rxjs';

import { AuthService } from './core/auth.service';
import { LanguageService } from './core/language.service';
import { Lang } from './core/models';
import { ThemeService } from './core/theme.service';
import { MESSAGES_ICON, initial } from './core/ui';
import { UnreadService } from './core/unread.service';
import { Logo } from './shared/logo';

/** One link in the sidebar. icon = SVG path data of a 24x24 stroke icon. */
interface NavItem {
  link: string;
  key: string; // translation key
  icon: string;
  fragment?: string; // e.g. 'coach' -> /dashboard#coach
  badge?: 'recs' | 'chat'; // which unread counter to show as a badge
}

// Simple stroke icons (24x24), one path each
const ICONS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  add: 'M12 8v8M8 12h8M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  analytics: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  plan: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5M8 14h3M8 17h6',
  history: 'M12 7v5l3 2M3.5 12a8.5 8.5 0 1 0 2.5-6M3 4v4h4',
  dishes: 'M3 12h18a9 9 0 0 1-18 0zM8 8c0-2 2-2 2-4M13 8c0-2 2-2 2-4',
  recs: 'M4 5h16v11H9l-5 4z',
  coach: 'M12 3l1.8 4.6L18 9.5l-4.2 1.9L12 16l-1.8-4.6L6 9.5l4.2-1.9zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z',
  profile: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c1-4 4-6 8-6s7 2 8 6',
  clients: 'M9 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM2.5 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.8c2 .7 3.2 2.5 3.6 5.2',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  messages: MESSAGES_ICON,
};

const UNREAD_POLL_MS = 30_000; // chat badge in the menu; an open chat polls every 5 s by itself

// The menu depends on the role (the routes are protected by guards as well)
const USER_NAV: NavItem[] = [
  { link: '/dashboard', key: 'nav.home', icon: ICONS.home },
  { link: '/add-meal', key: 'nav.addMeal', icon: ICONS.add },
  { link: '/meal-plan', key: 'nav.mealPlan', icon: ICONS.plan },
  { link: '/analytics', key: 'nav.analytics', icon: ICONS.analytics },
  { link: '/history', key: 'nav.history', icon: ICONS.history },
  { link: '/dishes', key: 'nav.dishes', icon: ICONS.dishes },
  { link: '/recommendations', key: 'nav.recommendations', icon: ICONS.recs, badge: 'recs' },
  { link: '/messages', key: 'nav.messages', icon: ICONS.messages, badge: 'chat' },
  { link: '/dashboard', key: 'nav.coach', icon: ICONS.coach, fragment: 'coach' },
  { link: '/profile', key: 'nav.profile', icon: ICONS.profile },
];
const NUTRITIONIST_NAV: NavItem[] = [
  { link: '/clients', key: 'nav.clients', icon: ICONS.clients },
  { link: '/messages', key: 'nav.messages', icon: ICONS.messages, badge: 'chat' },
  { link: '/recommendations', key: 'nav.recommendations', icon: ICONS.recs },
  { link: '/dishes', key: 'nav.dishes', icon: ICONS.dishes },
  { link: '/search', key: 'nav.search', icon: ICONS.search },
  { link: '/profile', key: 'nav.profile', icon: ICONS.profile },
];

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, NgTemplateOutlet, FormsModule, TranslatePipe, Logo],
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
  /** Phone layout (nutritionists): the menu panel under the top bar is open. */
  readonly menuOpen = signal(false);
  /** The small menu under the avatar (language, dark mode, profile, log out). */
  readonly userMenu = signal(false);
  /** Text in the top bar search; Enter opens /search?q=... */
  query = '';
  private userMenuBox = viewChild<ElementRef<HTMLElement>>('userMenuBox');

  constructor() {
    this.router.events
      .pipe(filter((e) => e instanceof NavigationEnd), takeUntilDestroyed())
      .subscribe(() => {
        this.menuOpen.set(false); // close the phone menu after choosing a page
        this.userMenu.set(false);
        if (!this.auth.isLoggedIn()) {
          this.unread.clear();
          return;
        }
        this.unread.refreshMessages();
        // Recommendations badge only for regular users (nutritionists write the recommendations)
        if (this.auth.isNutritionist()) this.unread.count.set(0);
        else this.unread.refresh();
      });
    // A new chat message can arrive while the user stays on one page: check the badge now and then
    interval(UNREAD_POLL_MS)
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        if (this.auth.isLoggedIn() && !document.hidden) this.unread.refreshMessages();
      });
  }

  /** Number on a menu item's badge (0 = no badge). */
  badgeCount(item: NavItem): number {
    if (item.badge === 'recs') return this.unread.count();
    if (item.badge === 'chat') return this.unread.messages();
    return 0;
  }

  ngOnInit(): void {
    this.lang.init();
  }

  /** Top bar search: go to the search page, which reads ?q= and searches right away. */
  search(): void {
    const q = this.query.trim();
    this.router.navigate(['/search'], { queryParams: q ? { q } : {} });
  }

  /** Close the avatar menu when the user clicks anywhere outside it... */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const box = this.userMenuBox()?.nativeElement;
    if (this.userMenu() && box && !box.contains(event.target as Node)) this.userMenu.set(false);
  }

  /** ...or presses Escape. */
  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.userMenu.set(false);
  }

  /** Language buttons in the menu: switch now and remember it in the profile. */
  changeLanguage(code: Lang): void {
    this.lang.use(code);
    this.auth.savePreferredLanguage(code);
  }
}
