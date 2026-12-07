import { Injectable, signal } from '@angular/core';

export type Theme = 'light' | 'dark';

const THEME_KEY = 'nutriscan.theme'; // the same key is read by the inline script in index.html

/**
 * Light / dark theme. The colours themselves are CSS variables in styles.scss under
 * html[data-theme="light|dark"]; this service only chooses and remembers the value.
 *
 * NOTE: inject this only in components (App, Dashboard). Never in AuthService, and never let
 * it inject TranslateService/LanguageService: the HTTP interceptor injects AuthService, and that
 * cycle stops en.json from loading (raw keys in the UI). See "Known pitfalls" in CLAUDE.md.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.initialTheme());

  constructor() {
    this.apply();
  }

  toggle(): void {
    const next: Theme = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    this.apply();
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // storage blocked -> the choice just isn't remembered after a refresh
    }
  }

  /** Puts the value on <html data-theme="...">; the CSS variables switch immediately. */
  private apply(): void {
    document.documentElement.setAttribute('data-theme', this.theme());
  }

  /** Saved choice first; otherwise follow the operating system setting. */
  private initialTheme(): Theme {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // storage blocked -> use the system preference
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
}
