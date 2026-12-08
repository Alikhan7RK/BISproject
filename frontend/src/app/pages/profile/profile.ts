import { NgTemplateOutlet } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { ApiService } from '../../core/api.service';
import { GOAL_LIMITS, GoalField, goalFieldsFromError, goalLimitParams, invalidGoalFields } from '../../core/goal-limits';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { HealthProfile, Lang, NutritionGoal, ProfileForm, PublicUser } from '../../core/models';
import { ThemeService } from '../../core/theme.service';
import { MESSAGES_ICON, initial } from '../../core/ui';
import { UnreadService } from '../../core/unread.service';
import { NumPipe, formatNumber } from '../../shared/num.pipe';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB, same limit as the backend

/** One of the three tiles in the profile header. */
interface StatTile {
  value: number;
  digits: number; // decimals to show (weight 72.5)
  unit: string; // translation key
  label: string; // translation key
}

/** Which row of the settings list is expanded. */
type Panel = 'info' | 'goal' | 'nutritionist' | null;

/**
 * Profile: header (avatar, name, three stat tiles) + a settings list. The rows "Personal info",
 * "My goal" and "My nutritionist" open their form inside the list; Language and Dark mode work
 * right in the row. On phones the list also links to History, Recommendations and Search,
 * because the bottom tab bar has no room for them.
 */
@Component({
  selector: 'app-profile',
  imports: [FormsModule, NgTemplateOutlet, RouterLink, TranslatePipe, NumPipe],
  template: `
    @if (auth.user(); as u) {
      <!-- Header: avatar, name, role, stat tiles -->
      <section class="card prof-head rise">
        <div class="who">
          @if (avatarUrl(); as url) {
            <img class="avatar big-avatar" [src]="url" alt="" />
          } @else {
            <span class="avatar big-avatar">{{ initial(u.first_name || u.username) }}</span>
          }
          <div class="who-text">
            <strong class="name">{{ displayName() }}</strong>
            <div class="row who-meta">
              <span class="chip accent">{{ 'role.' + u.role | translate }}</span>
              <span class="muted small">{{ '@' + u.username }}</span>
            </div>
          </div>
        </div>
        @if (tiles().length) {
          <div class="tiles">
            @for (t of tiles(); track t.label) {
              <div class="stat-tile">
                <span class="num">{{ t.value | num: t.digits }}<small class="unit"> {{ t.unit | translate }}</small></span>
                <span class="muted">{{ t.label | translate }}</span>
              </div>
            }
          </div>
        }
      </section>

      <!-- Settings list -->
      <section class="card list-card rise">
        <!-- Personal info + avatar -->
        <button type="button" class="list-row" [attr.aria-expanded]="open() === 'info'" (click)="toggle('info')">
          <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4 4-6 8-6s7 2 8 6" /></svg></span>
          <span class="grow">{{ 'profile.personalInfo' | translate }}</span>
          <ng-container *ngTemplateOutlet="chevron; context: { on: open() === 'info' }" />
        </button>
        @if (open() === 'info') {
          <div class="panel">
            <div class="row" style="gap: 10px; margin-bottom: 14px">
              <!-- the label opens the hidden file input -->
              <label class="btn secondary sm photo-btn">
                <input class="file-input" type="file" accept="image/*" (change)="onAvatar($event)" />
                {{ 'profile.avatar' | translate }}
              </label>
              <span class="muted small">{{ 'profile.avatarHint' | translate }}</span>
            </div>
            <div class="grid form-grid">
              <label>{{ 'profile.firstName' | translate }}<input [(ngModel)]="form.first_name" maxlength="150" /></label>
              <label>{{ 'profile.lastName' | translate }}<input [(ngModel)]="form.last_name" maxlength="150" /></label>
              <label>{{ 'profile.email' | translate }}<input type="email" [(ngModel)]="form.email" /></label>
              <label>{{ 'profile.language' | translate }}
                <select [(ngModel)]="form.preferred_language">
                  @for (l of lang.languages; track l.code) { <option [value]="l.code">{{ l.label }}</option> }
                </select>
              </label>
            </div>
            <label>{{ 'profile.bio' | translate }}<textarea [(ngModel)]="form.bio" rows="3"></textarea></label>
            <div class="row">
              <button class="btn" type="button" (click)="saveProfile()" [disabled]="savingProfile()">{{ 'common.save' | translate }}</button>
              @if (profileSaved()) { <span class="success">✓ {{ 'common.saved' | translate }}</span> }
            </div>
            @if (profileError()) { <p class="error">{{ profileError() | translate }}</p> }
          </div>
        }

        <!-- Nutrition goal -->
        <button type="button" class="list-row" [attr.aria-expanded]="open() === 'goal'" (click)="toggle('goal')">
          <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.6" fill="currentColor" /></svg></span>
          <span class="grow">{{ 'profile.goal' | translate }}</span>
          @if (goal(); as g) { <span class="value">{{ g.daily_calories | num }} {{ 'common.kcal' | translate }}</span> }
          <ng-container *ngTemplateOutlet="chevron; context: { on: open() === 'goal' }" />
        </button>
        @if (open() === 'goal' && goal(); as g) {
          <div class="panel">
            <div class="grid form-grid">
              <label>{{ 'profile.goalType' | translate }}
                <select [(ngModel)]="g.goal_type">
                  <option value="lose">{{ 'goal.lose' | translate }}</option>
                  <option value="keep">{{ 'goal.keep' | translate }}</option>
                  <option value="gain">{{ 'goal.gain' | translate }}</option>
                </select>
              </label>
              <label>{{ 'common.kcal' | translate }} / {{ 'profile.day' | translate }}
                <input type="number" inputmode="numeric" step="1" [min]="limits.daily_calories[0]" [max]="limits.daily_calories[1]"
                       [class.invalid]="goalErrors().includes('daily_calories')" [attr.aria-invalid]="goalErrors().includes('daily_calories')"
                       [(ngModel)]="g.daily_calories" (ngModelChange)="clearGoalError('daily_calories')" />
              </label>
              <label>{{ 'nutrients.protein' | translate }}, {{ 'common.g' | translate }}
                <input type="number" inputmode="numeric" step="1" [min]="limits.daily_protein[0]" [max]="limits.daily_protein[1]"
                       [class.invalid]="goalErrors().includes('daily_protein')" [attr.aria-invalid]="goalErrors().includes('daily_protein')"
                       [(ngModel)]="g.daily_protein" (ngModelChange)="clearGoalError('daily_protein')" />
              </label>
              <label>{{ 'nutrients.fat' | translate }}, {{ 'common.g' | translate }}
                <input type="number" inputmode="numeric" step="1" [min]="limits.daily_fat[0]" [max]="limits.daily_fat[1]"
                       [class.invalid]="goalErrors().includes('daily_fat')" [attr.aria-invalid]="goalErrors().includes('daily_fat')"
                       [(ngModel)]="g.daily_fat" (ngModelChange)="clearGoalError('daily_fat')" />
              </label>
              <label>{{ 'nutrients.carbs' | translate }}, {{ 'common.g' | translate }}
                <input type="number" inputmode="numeric" step="1" [min]="limits.daily_carbs[0]" [max]="limits.daily_carbs[1]"
                       [class.invalid]="goalErrors().includes('daily_carbs')" [attr.aria-invalid]="goalErrors().includes('daily_carbs')"
                       [(ngModel)]="g.daily_carbs" (ngModelChange)="clearGoalError('daily_carbs')" />
              </label>
            </div>
            <div class="row">
              <button class="btn" type="button" [disabled]="goalBusy()" (click)="save(g)">{{ 'common.save' | translate }}</button>
              @if (saved()) { <span class="success">✓ {{ 'common.saved' | translate }}</span> }
            </div>
            <!-- Out-of-range numbers (checked here and by the backend) or a failed request: the form stays open -->
            @if (goalError() === 'invalid') { <p class="error" role="alert">{{ 'macros.invalid' | translate: limitParams() }}</p> }
            @if (goalError() === 'failed') { <p class="error" role="alert">{{ 'macros.saveError' | translate }}</p> }
          </div>
        }

        <!-- Answer the onboarding questions again -> a new calculated plan (regular users only) -->
        @if (!auth.isNutritionist()) {
          <a class="list-row" routerLink="/onboarding">
            <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4" /></svg></span>
            <span class="grow">{{ 'profile.redoOnboarding' | translate }}</span>
            <ng-container *ngTemplateOutlet="chevron; context: { on: false }" />
          </a>
        }

        <!-- Choosing a nutritionist: regular users only -->
        @if (!auth.isNutritionist()) {
          <button type="button" class="list-row" [attr.aria-expanded]="open() === 'nutritionist'" (click)="toggle('nutritionist')">
            <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z" /></svg></span>
            <span class="grow">{{ 'profile.myNutritionist' | translate }}</span>
            <span class="value ellipsis">{{ u.nutritionist_detail ? fullName(u.nutritionist_detail) : ('profile.notChosen' | translate) }}</span>
            <ng-container *ngTemplateOutlet="chevron; context: { on: open() === 'nutritionist' }" />
          </button>
          @if (open() === 'nutritionist') {
            <div class="panel">
              @if (u.nutritionist_detail; as n) {
                <div class="tile">
                  @if (n.avatar) { <img class="avatar" [src]="n.avatar" alt="" style="width: 42px; height: 42px" /> }
                  @else { <span class="avatar" style="width: 42px; height: 42px">{{ initial(n.first_name || n.username) }}</span> }
                  <div class="grow">
                    <div class="tile-title">{{ fullName(n) }}</div>
                    @if (n.bio) { <div class="muted small">{{ n.bio }}</div> }
                  </div>
                </div>
              } @else {
                <p class="muted">{{ 'profile.noNutritionist' | translate }}</p>
              }
              <label class="search-field" style="margin-top: 12px">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
                <span class="sr-only">{{ 'profile.searchNutritionist' | translate }}</span>
                <input type="search" [(ngModel)]="query" (ngModelChange)="searchNutritionists()" [placeholder]="'profile.searchNutritionist' | translate" />
              </label>
              <div class="picker">
                @for (n of nutritionists(); track n.id) {
                  <div class="tile">
                    <div class="grow">
                      <div class="tile-title">{{ fullName(n) }}</div>
                      @if (n.bio) { <div class="muted small">{{ n.bio }}</div> }
                    </div>
                    <button class="btn sm" type="button" (click)="chooseNutritionist(n)" [disabled]="n.id === u.nutritionist">
                      {{ 'profile.choose' | translate }}
                    </button>
                  </div>
                } @empty {
                  <p class="muted">{{ 'common.nothingFound' | translate }}</p>
                }
              </div>
              @if (nutritionistError()) { <p class="error">{{ 'profile.saveError' | translate }}</p> }
            </div>
          }
        }

        <!-- Language: EN / RU / KZ right in the row -->
        <div class="list-row static">
          <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></svg></span>
          <span class="grow">{{ 'nav.language' | translate }}</span>
          <div class="segmented lang-seg" role="group" [attr.aria-label]="'nav.language' | translate">
            @for (l of lang.languages; track l.code) {
              <button type="button" [class.active]="lang.current() === l.code" [attr.aria-pressed]="lang.current() === l.code" (click)="changeLanguage(l.code)">{{ l.label }}</button>
            }
          </div>
        </div>

        <!-- Dark mode switch -->
        <button type="button" class="list-row" role="switch" [attr.aria-checked]="theme.theme() === 'dark'" (click)="theme.toggle()">
          <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg></span>
          <span class="grow">{{ 'nav.darkMode' | translate }}</span>
          <span class="switch-track" [class.on]="theme.theme() === 'dark'"><span></span></span>
        </button>

        <!-- Phones only (regular users): pages that are not in the bottom tab bar -->
        @if (!auth.isNutritionist()) {
          @for (l of phoneLinks; track l.link) {
            <a class="list-row phone-row" [routerLink]="l.link">
              <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path [attr.d]="l.icon" /></svg></span>
              <span class="grow">{{ l.key | translate }}</span>
              @if (badgeCount(l.badge); as n) { <span class="badge">{{ n }}</span> }
              <ng-container *ngTemplateOutlet="chevron; context: { on: false }" />
            </a>
          }
        }

        <button type="button" class="list-row danger-row" (click)="auth.logout()">
          <span class="list-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10" /></svg></span>
          <span class="grow">{{ 'nav.logout' | translate }}</span>
        </button>
      </section>
    }

    <!-- Chevron on the right of a row; turns down when the row is open -->
    <ng-template #chevron let-on="on">
      <svg class="chev" [class.on]="on" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
    </ng-template>
  `,
  styles: `
    .prof-head { display: flex; flex-wrap: wrap; align-items: center; gap: 20px 28px; }
    .who { display: flex; align-items: center; gap: 16px; flex: 1 1 260px; min-width: 0; }
    .big-avatar { width: 84px; height: 84px; font-size: 32px; box-shadow: 0 0 0 4px var(--soft); }
    .who-text { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
    .name { font-family: var(--font-head); font-size: 24px; font-weight: 800; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .who-meta { gap: 8px; }
    .tiles { display: flex; gap: 10px; flex: 1 1 320px; }
    .unit { font-size: 12px; font-weight: 600; color: var(--muted); }
    .list-card { padding: 8px 20px; }
    .list-row.static { cursor: default; }
    .value { white-space: nowrap; }
    .ellipsis { max-width: 40%; overflow: hidden; text-overflow: ellipsis; }
    .chev { flex: none; color: var(--muted); transition: transform 0.2s; }
    .chev.on { transform: rotate(90deg); }
    .panel { padding: 14px 4px 18px; border-bottom: 1px solid var(--soft); }
    .form-grid { gap: 0 16px; }
    input.invalid { border-color: var(--danger); }
    .photo-btn { margin: 0; color: var(--text); }
    .picker { margin-top: 12px; display: flex; flex-direction: column; gap: 8px; }
    .picker .tile + .tile { margin-top: 0; }
    .lang-seg { min-width: 150px; }
    .switch-track { width: 42px; height: 24px; border-radius: 12px; background: var(--track); position: relative; flex: none; }
    .switch-track > span { position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: var(--hero-text); transition: left 0.2s; }
    .switch-track.on > span { left: 21px; }
    @media (min-width: 900px) { .phone-row { display: none; } }
  `,
})
export class ProfilePage implements OnInit {
  protected auth = inject(AuthService);
  protected lang = inject(LanguageService);
  protected theme = inject(ThemeService);
  protected unread = inject(UnreadService);
  private api = inject(ApiService);

  protected readonly initial = initial;

  /** Links shown in the list only on phones (svg path = small icon). */
  readonly phoneLinks: { link: string; key: string; icon: string; badge?: 'recs' | 'chat' }[] = [
    { link: '/history', key: 'nav.history', icon: 'M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7M3 4v4h4' },
    { link: '/recommendations', key: 'nav.recommendations', icon: 'M4 5h16v11H8l-4 4z', badge: 'recs' },
    { link: '/messages', key: 'nav.messages', icon: MESSAGES_ICON, badge: 'chat' },
    { link: '/search', key: 'nav.search', icon: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4' },
  ];

  /** Number on a link's badge (0 = no badge). */
  badgeCount(badge?: 'recs' | 'chat'): number {
    if (badge === 'recs') return this.unread.count();
    if (badge === 'chat') return this.unread.messages();
    return 0;
  }

  goal = signal<NutritionGoal | null>(null);
  health = signal<HealthProfile | null>(null); // null until the health profile exists (sprint)
  saved = signal(false);
  open = signal<Panel>(null);

  // Goal form checks: the same limits as the backend (core/goal-limits.ts)
  protected readonly limits = GOAL_LIMITS;
  goalErrors = signal<GoalField[]>([]); // fields with a red border
  goalError = signal<'invalid' | 'failed' | null>(null); // message under the form
  goalBusy = signal(false);
  /** "calories 500–8,000 kcal, protein 1–500 g, ..." in the number format of the current language. */
  readonly limitParams = computed(() => {
    const lang = this.lang.current();
    return goalLimitParams((n) => formatNumber(n, lang));
  });

  /** First + last name if filled in, otherwise the username. */
  readonly displayName = computed(() => {
    const u = this.auth.user();
    return u ? `${u.first_name} ${u.last_name}`.trim() || u.username : '';
  });

  /**
   * Header tiles: weight, height, age when we know them (health profile / goal), then the daily
   * calorie goal and protein goal as fallbacks. Always at most three.
   */
  readonly tiles = computed<StatTile[]>(() => {
    const h = this.health();
    const g = this.goal();
    const out: StatTile[] = [];
    const weight = Number(h?.weight_kg ?? g?.weight_kg);
    if (weight > 0) out.push({ value: weight, digits: 1, unit: 'profile.kg', label: 'profile.weight' });
    if (h?.height_cm) out.push({ value: h.height_cm, digits: 0, unit: 'profile.cm', label: 'profile.height' });
    const age = ageFrom(h?.birth_date);
    if (age) out.push({ value: age, digits: 0, unit: 'profile.years', label: 'profile.age' });
    if (g) {
      out.push({ value: g.daily_calories, digits: 0, unit: 'common.kcal', label: 'dashboard.dailyGoal' });
      out.push({ value: g.daily_protein, digits: 0, unit: 'common.g', label: 'nutrients.protein' });
    }
    return out.slice(0, 3);
  });

  // Personal info form (a copy of the user, saved with the Save button)
  form: ProfileForm = { first_name: '', last_name: '', email: '', bio: '', preferred_language: 'en' };
  avatarFile: File | null = null;
  avatarUrl = signal<string | null>(null); // the saved avatar, or a preview of the new file
  savingProfile = signal(false);
  profileSaved = signal(false);
  profileError = signal(''); // translation key ('' = no error)

  // Nutritionist picker
  query = '';
  nutritionists = signal<PublicUser[]>([]);
  nutritionistError = signal(false);

  ngOnInit(): void {
    const u = this.auth.user(); // always loaded here: authGuard runs before this page
    if (u) {
      this.form = {
        first_name: u.first_name, last_name: u.last_name, email: u.email,
        bio: u.bio, preferred_language: u.preferred_language,
      };
      this.avatarUrl.set(u.avatar);
    }
    this.api.goal().subscribe((g) => this.goal.set(g));
    this.api.healthProfile().subscribe((h) => this.health.set(h));
  }

  /** Opens a row of the list (and closes the open one); a second click closes it. */
  toggle(panel: Panel): void {
    this.open.set(this.open() === panel ? null : panel);
    this.saved.set(false);
    this.profileSaved.set(false);
    this.goalErrors.set([]);
    this.goalError.set(null);
    if (this.open() === 'nutritionist') this.searchNutritionists();
  }

  /** Language row: switch now, remember it in the profile and in the form below. */
  changeLanguage(code: Lang): void {
    this.lang.use(code);
    this.auth.savePreferredLanguage(code);
    this.form.preferred_language = code;
  }

  /** Check the photo in the browser first (the backend checks it again). */
  onAvatar(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0] ?? null;
    this.profileError.set('');
    if (file && (!file.type.startsWith('image/') || file.size > MAX_AVATAR_BYTES)) {
      this.profileError.set('profile.avatarInvalid');
      this.avatarFile = null;
      return;
    }
    this.avatarFile = file;
    this.avatarUrl.set(file ? URL.createObjectURL(file) : (this.auth.user()?.avatar ?? null));
  }

  saveProfile(): void {
    this.savingProfile.set(true);
    this.profileSaved.set(false);
    this.profileError.set('');
    this.auth.updateProfile(this.form, this.avatarFile).subscribe({
      next: (u) => {
        this.lang.use(u.preferred_language); // switch the UI language right away
        this.avatarFile = null;
        this.avatarUrl.set(u.avatar);
        this.profileSaved.set(true);
        this.savingProfile.set(false);
      },
      error: (err) => {
        // Show a specific message for the two fields the backend validates the most
        const field = err.error?.avatar ? 'profile.avatarInvalid' : err.error?.email ? 'profile.emailInvalid' : 'profile.saveError';
        this.profileError.set(field);
        this.savingProfile.set(false);
      },
    });
  }

  searchNutritionists(): void {
    const term = this.query;
    this.api.nutritionists(term).subscribe((page) => {
      if (term === this.query) this.nutritionists.set(page.results); // ignore late answers
    });
  }

  chooseNutritionist(n: PublicUser): void {
    this.nutritionistError.set(false);
    this.auth.updateMe({ nutritionist: n.id }).subscribe({
      next: () => this.open.set(null),
      error: () => this.nutritionistError.set(true),
    });
  }

  fullName(u: PublicUser): string {
    return `${u.first_name} ${u.last_name}`.trim() || u.username;
  }

  /** The user typed in a field: its red border goes away (the message stays until the next Save). */
  clearGoalError(field: GoalField): void {
    this.saved.set(false);
    this.goalErrors.update((list) => list.filter((f) => f !== field));
  }

  save(g: NutritionGoal): void {
    this.saved.set(false);
    // Check here first: no request for numbers the backend would refuse anyway
    const invalid = invalidGoalFields(g);
    this.goalErrors.set(invalid);
    this.goalError.set(invalid.length ? 'invalid' : null);
    if (invalid.length || this.goalBusy()) return;

    this.goalBusy.set(true);
    this.api.updateGoal(g).subscribe({
      next: (res) => {
        this.goal.set(res); // new object -> the header tiles update too
        this.saved.set(true);
        this.goalBusy.set(false);
      },
      error: (err) => {
        // 400 from the serializer names the bad fields: mark them. Anything else: "could not save".
        // We show our own translated text, not the backend's English sentence, so EN/RU/KZ stay consistent.
        const fields = goalFieldsFromError(err);
        this.goalErrors.set(fields);
        this.goalError.set(fields.length ? 'invalid' : 'failed');
        this.goalBusy.set(false);
      },
    });
  }
}

/** Full years from "YYYY-MM-DD", or 0 if unknown. */
function ageFrom(birth: string | null | undefined): number {
  if (!birth) return 0;
  const [y, m, d] = birth.split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
  return age > 0 ? age : 0;
}
