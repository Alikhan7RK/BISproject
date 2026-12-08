import { Component, ElementRef, OnDestroy, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { Subject, Subscription, catchError, debounceTime, of, switchMap } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { LanguageService } from '../../core/language.service';
import { AiRecognition, Dish, MealType, Prediction } from '../../core/models';
import { initial, mealTypeForNow, tintClass } from '../../core/ui';
import { NumPipe } from '../../shared/num.pipe';

/**
 * Below this confidence the AI's best guess is NOT pre-selected: the user sees a warning
 * and chooses the dish. 0.5 was too low (a 50% "fried rice" was auto-selected on real photos).
 */
const MIN_CONFIDENCE = 0.6;

/**
 * Below this (and with no answer from Gemini) the photo probably shows no food at all
 * (a keyboard, a face): we say so calmly instead of listing three random dishes.
 */
const NO_FOOD_CONFIDENCE = 0.3;

const SEARCH_DELAY_MS = 250; // manual search: wait until the user stops typing

/**
 * The main AI feature:
 * 1. user picks a photo  2. backend model returns top-3 dishes
 * 3. user confirms one (or searches manually)  4. meal is saved.
 */
@Component({
  selector: 'app-add-meal',
  imports: [FormsModule, RouterLink, TranslatePipe, NumPipe],
  template: `
    <!-- One centered column until there is something to show on the right, then two columns -->
    <div class="add-wrap" [class.two]="twoCol()">
    <div class="page-head">
      <div>
        <a class="btn secondary icon" routerLink="/dashboard" [attr.aria-label]="'common.back' | translate">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
        </a>
        <h1>{{ 'addMeal.title' | translate }}</h1>
      </div>
    </div>

    <div class="add-grid">
      <!-- 1. Photo: dark green scanner frame with saffron corners -->
      <section class="add-col rise" [attr.aria-label]="'addMeal.photo' | translate">
        <div class="scanner">
          <span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span>
          @if (cameraOn()) {
            <!-- Live camera inside the frame. srcObject = the MediaStream from getUserMedia -->
            <video #cameraVideo class="preview" [class.mirror]="facing() === 'user'" [srcObject]="stream()"
                   autoplay playsinline muted [attr.aria-label]="'addMeal.cameraPreview' | translate"></video>
            @if (!stream()) { <span class="scanner-hint">{{ 'addMeal.cameraStarting' | translate }}</span> }
            <div class="cam-bar">
              <button type="button" class="btn on-hero sm" (click)="stopCamera()">{{ 'common.cancel' | translate }}</button>
              <button type="button" class="shutter" [disabled]="!stream()" [attr.aria-label]="'addMeal.capture' | translate"
                      [title]="'addMeal.capture' | translate" (click)="capture()"><span></span></button>
              @if (canSwitch()) {
                <button type="button" class="btn on-hero sm" (click)="switchCamera()">{{ 'addMeal.switchCamera' | translate }}</button>
              } @else { <span class="cam-spacer"></span> }
            </div>
          } @else if (previewUrl()) {
            <img [src]="previewUrl()" alt="" class="preview" />
          } @else {
            <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M21 16l-5-5-9 8" /></svg>
            <span class="scanner-hint">{{ 'addMeal.photo' | translate }}</span>
          }
          <!-- the scan line exists only while the AI is working, and stays inside the frame (overflow: hidden) -->
          @if (loading()) {
            <span class="scan-line"></span>
            <span class="float-chip analyzing" role="status"><span class="pulse" aria-hidden="true"></span>{{ 'addMeal.analyzing' | translate }}</span>
          }
        </div>

        <!-- Best result: a white card that overlaps the bottom of the photo -->
        @if (!hideSuggestions() && best(); as b) {
          <button type="button" class="best rise" [class.on]="selected()?.id === b.dish.id" [attr.aria-pressed]="selected()?.id === b.dish.id"
                  (click)="select(b.dish, b.confidence)">
            <span class="photo best-thumb" [class]="tint(b.dish.id)">
              {{ initial(lang.localName(b.dish)) }}
              @if (b.dish.image || previewUrl(); as src) { <img [src]="src" alt="" (error)="$any($event.target).style.display = 'none'" /> }
            </span>
            <span class="best-text">
              <span class="row between best-top">
                <strong class="best-name">{{ lang.localName(b.dish) }}</strong>
                <span class="chip accent">{{ b.confidence * 100 | num }}%</span>
              </span>
              @if (geminiAgrees()) { <span class="chip accent gem-ok">✓ {{ 'addMeal.geminiConfirmed' | translate }}</span> }
              <span class="muted small">{{ +b.dish.calories * b.dish.default_portion_grams / 100 | num }} {{ 'common.kcal' | translate }} · {{ b.dish.default_portion_grams | num }} {{ 'common.g' | translate }}</span>
              <span class="pcf small">
                <span><i style="background: var(--saffron)"></i>{{ 'addMeal.p' | translate }} {{ +b.dish.protein * b.dish.default_portion_grams / 100 | num }}</span>
                <span><i style="background: var(--mint)"></i>{{ 'addMeal.c' | translate }} {{ +b.dish.carbs * b.dish.default_portion_grams / 100 | num }}</span>
                <span><i style="background: var(--rose)"></i>{{ 'addMeal.f' | translate }} {{ +b.dish.fat * b.dish.default_portion_grams / 100 | num }} {{ 'common.g' | translate }}</span>
              </span>
            </span>
          </button>
        }

        <div class="row">
          <!-- the label opens the hidden file input, so it looks like a normal button -->
          <label class="btn secondary file-btn">
            <input class="file-input" type="file" accept="image/*" (change)="onFile($event)" />
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M21 16l-5-5-9 8" /></svg>
            {{ (previewUrl() ? 'addMeal.changePhoto' : 'addMeal.choosePhoto') | translate }}
          </label>
          <!-- Camera in the page (getUserMedia): laptops and phones -->
          <button type="button" class="btn secondary file-btn" (click)="startCamera()" [disabled]="cameraOn()">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
            {{ 'addMeal.takePhoto' | translate }}
          </button>
          <!-- Phones only: the native camera app via capture="environment" (hidden on desktop by CSS) -->
          <label class="btn secondary file-btn phone-only">
            <input class="file-input" type="file" accept="image/*" capture="environment" (change)="onFile($event)" />
            {{ 'addMeal.phoneCamera' | translate }}
          </label>
        </div>
        @if (previewUrl() && !cameraOn()) {
          <div class="row">
            <button class="btn grow-btn" type="button" (click)="recognize()" [disabled]="loading()">
              {{ (loading() ? 'addMeal.recognizing' : 'addMeal.recognize') | translate }}
            </button>
          </div>
        }
        <!-- Our model has answered, Gemini (second opinion) is still thinking -->
        @if (geminiState() === 'asking' && !loading()) {
          <p class="gem-asking muted small" role="status"><span class="pulse" aria-hidden="true"></span>{{ 'addMeal.askingGemini' | translate }}</p>
        }
        @if (cameraError()) {
          <div class="warn-box" role="alert">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></svg>
            <span>{{ cameraError() | translate }}</span>
          </div>
        }
        <!-- Always available: the user can overrule the AI even when it is confident (plov -> "pizza 98%") -->
        <button class="btn secondary block" type="button" (click)="openManual()">{{ 'addMeal.chooseManually' | translate }}</button>

        <!-- error() holds a translation key, so the message follows the selected language -->
        @if (error()) {
          <div class="warn-box" role="alert">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></svg>
            <span>{{ error() | translate }}</span>
          </div>
        }
      </section>

      @if (twoCol()) {
      <section class="add-col rise">
        <!-- No food on the photo (Gemini says so, or our model is very unsure and Gemini is unavailable) -->
        @if (hideSuggestions()) {
          <div class="card nofood rise" role="status">
            <span class="nofood-icon" aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4M8.5 11h5" /></svg>
            </span>
            <p class="nofood-text">{{ (noFood() === 'gemini' ? 'addMeal.noFood' : 'addMeal.noFoodLowConf') | translate }}</p>
            <div class="row nofood-btns">
              <label class="btn secondary file-btn">
                <input class="file-input" type="file" accept="image/*" (change)="onFile($event)" />
                {{ 'addMeal.changePhoto' | translate }}
              </label>
              <button type="button" class="btn file-btn" (click)="openManual()">{{ 'addMeal.chooseManuallyShort' | translate }}</button>
            </div>
            <button type="button" class="link-btn small" (click)="showAnyway.set(true)">{{ 'addMeal.showAnyway' | translate }}</button>
          </div>
        }

        <!-- At most ONE warning: "our model and Gemini disagree" replaces "our model is not sure" -->
        @if (warning(); as w) {
          <div class="warn-box rise" role="status">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></svg>
            <span>{{ (w === 'disagree' ? 'addMeal.notSure' : 'addMeal.lowConfidence') | translate }}</span>
          </div>
        }

        <!-- 2. AI suggestions: our top 3 (+ Gemini's answer as a 4th card when it disagrees) -->
        @if ((predictions().length || geminiDisagrees()) && !hideSuggestions()) {
          <div class="card rise">
            <div class="card-head">
              <h2>{{ 'addMeal.suggestions' | translate }}</h2>
              <span class="muted small">{{ 'addMeal.choose' | translate }}</span>
            </div>
            @for (p of predictions(); track p.label; let first = $first) {
              <button type="button" class="pred" [class.on]="!!p.dish && selected()?.id === p.dish.id"
                      [disabled]="!p.dish" [attr.aria-pressed]="!!p.dish && selected()?.id === p.dish.id"
                      (click)="select(p.dish, p.confidence)">
                <span class="row between">
                  <strong>{{ p.dish ? lang.localName(p.dish) : p.label }}</strong>
                  <strong>{{ p.confidence * 100 | num }}%</strong>
                </span>
                <span class="pred-bar"><span [style.width.%]="p.confidence * 100"></span></span>
                <span class="row between">
                  @if (p.dish) { <span class="muted small">{{ p.dish.calories | num }} {{ 'common.kcalPer100' | translate }}</span> }
                  @else { <span class="muted small">{{ 'addMeal.notInCatalog' | translate }}</span> }
                  @if (first && geminiAgrees()) { <span class="chip accent">✓ {{ 'addMeal.geminiConfirmed' | translate }}</span> }
                </span>
              </button>
            }
            <!-- Gemini's dish: from our catalog (matched_dish) or only Gemini's own estimate per 100 g -->
            @if (geminiDisagrees() && gemini(); as g) {
              <button type="button" class="pred gem" [class.on]="!!g.matched_dish && selected()?.id === g.matched_dish.id"
                      [attr.aria-pressed]="!!g.matched_dish && selected()?.id === g.matched_dish.id" [disabled]="addingDish()" (click)="pickGemini(g)">
                <span class="row gem-row">
                  @if (g.matched_dish; as d) {
                    @if (d.image) { <img class="dish-initial" [src]="d.image" alt="" /> }
                    @else { <span class="dish-initial" [class]="tint(d.id)">{{ initial(lang.localName(d)) }}</span> }
                  } @else {
                    <span class="dish-initial gem-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" /></svg>
                    </span>
                  }
                  <span class="grow gem-text">
                    @if (g.matched_dish; as d) {
                      <strong>{{ 'addMeal.geminiLabel' | translate }}: {{ lang.localName(d) }}</strong>
                      <span class="muted small">{{ d.calories | num }} {{ 'common.kcalPer100' | translate }}</span>
                    } @else {
                      <!-- Not in our catalog: a click saves Gemini's answer as a new dish, then selects it -->
                      <strong>{{ (addingDish() ? 'addMeal.geminiAdding' : 'addMeal.geminiAdd') | translate: { name: geminiName(g), kcal: (g.calories_100g | num) } }}</strong>
                      <span class="pcf small">
                        <span><i style="background: var(--saffron)"></i>{{ 'addMeal.p' | translate }} {{ g.protein_100g | num }}</span>
                        <span><i style="background: var(--mint)"></i>{{ 'addMeal.c' | translate }} {{ g.carbs_100g | num }}</span>
                        <span><i style="background: var(--rose)"></i>{{ 'addMeal.f' | translate }} {{ g.fat_100g | num }} {{ 'common.g' | translate }}</span>
                      </span>
                    }
                  </span>
                </span>
              </button>
            }
          </div>
        }

        <!-- Manual choice from the catalog (also when the model is not ready) -->
        @if (manualOpen()) {
          <div class="card rise">
            <h2>{{ 'addMeal.searchDish' | translate }}</h2>
            <label class="search-field">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
              <span class="sr-only">{{ 'addMeal.searchDish' | translate }}</span>
              <input type="search" [(ngModel)]="query" (ngModelChange)="searchDishes()" [placeholder]="'common.searchPlaceholder' | translate" />
            </label>
            <!-- The server searches the WHOLE catalog (all pages), not only the first 20 dishes -->
            <p class="muted small found">
              @if (searching()) { {{ 'common.loading' | translate }} } @else { {{ 'dishes.count' | translate: { n: results().length } }} }
            </p>
            <div class="results">
              @for (d of results(); track d.id) {
                <button type="button" class="tile pick" [class.on]="selected()?.id === d.id" (click)="select(d, null)">
                  @if (d.image) { <img class="dish-initial" [src]="d.image" alt="" loading="lazy" /> }
                  @else { <span class="dish-initial" [class]="tint(d.id)">{{ initial(lang.localName(d)) }}</span> }
                  <span class="grow tile-title">{{ lang.localName(d) }}</span>
                  <span class="muted small" style="white-space: nowrap">{{ d.calories | num }} {{ 'common.kcalPer100' | translate }}</span>
                </button>
              } @empty {
                @if (!searching()) { <p class="muted">{{ 'common.nothingFound' | translate }}</p> }
              }
            </div>
          </div>
        }

        <!-- 3. Confirm: meal type, portion, live nutrients, save -->
        @if (selected(); as dish) {
          <div class="card rise">
            <h2>{{ 'addMeal.confirm' | translate }}: {{ lang.localName(dish) }}</h2>
            <div class="chips" role="group" [attr.aria-label]="'addMeal.mealType' | translate">
              @for (t of mealTypes; track t) {
                <button type="button" class="chip" [class.active]="mealType === t" [attr.aria-pressed]="mealType === t" (click)="mealType = t">
                  {{ 'mealType.' + t | translate }}
                </button>
              }
            </div>

            <div class="portion">
              <span class="portion-label">{{ 'addMeal.portion' | translate }}</span>
              <div class="row">
                <button type="button" class="btn secondary icon" [attr.aria-label]="'addMeal.less' | translate" (click)="changePortion(-10)">−</button>
                <input type="number" min="10" step="10" [(ngModel)]="portion" [attr.aria-label]="'addMeal.portion' | translate" />
                <button type="button" class="btn secondary icon" [attr.aria-label]="'addMeal.more' | translate" (click)="changePortion(10)">+</button>
              </div>
            </div>

            <div class="nutri">
              <div><span class="num">{{ +dish.calories * portion / 100 | num }}</span><span class="muted small">{{ 'common.kcal' | translate }}</span></div>
              <div><span class="num">{{ +dish.protein * portion / 100 | num }} {{ 'common.g' | translate }}</span><span class="muted small">{{ 'nutrients.protein' | translate }}</span></div>
              <div><span class="num">{{ +dish.fat * portion / 100 | num }} {{ 'common.g' | translate }}</span><span class="muted small">{{ 'nutrients.fat' | translate }}</span></div>
              <div><span class="num">{{ +dish.carbs * portion / 100 | num }} {{ 'common.g' | translate }}</span><span class="muted small">{{ 'nutrients.carbs' | translate }}</span></div>
            </div>

            <button class="btn block" type="button" (click)="save()" [disabled]="saving()">{{ 'common.save' | translate }}</button>
          </div>
        }
      </section>
      }
    </div>
    </div>
  `,
  styles: `
    /* Empty state: one centered column; with results: two columns (max-width grows smoothly) */
    .add-wrap { max-width: 720px; margin-inline: auto; transition: max-width 0.35s ease; }
    .add-wrap.two { max-width: 1180px; }
    .add-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px; align-items: start; }
    @media (min-width: 900px) { .two .add-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (prefers-reduced-motion: reduce) { .add-wrap { transition: none; } }
    .add-col { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
    .nofood { display: flex; flex-direction: column; align-items: center; gap: 12px; text-align: center; }
    .nofood-icon { width: 52px; height: 52px; border-radius: 50%; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent); }
    .nofood-text { margin: 0; font-weight: 600; line-height: 1.5; }
    .nofood-btns { width: 100%; }
    .link-btn { border: 0; background: none; padding: 6px; color: var(--muted); font: inherit; text-decoration: underline; cursor: pointer; }
    .add-col .card, .add-col .warn-box { margin: 0; }
    /* contain: paint = nothing inside (scan line, chip) can ever be drawn outside the frame */
    .scanner { position: relative; overflow: hidden; contain: paint; aspect-ratio: 4 / 3; border-radius: 26px; background: var(--hero); color: var(--hero-soft);
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; }
    .scanner-hint { font-weight: 600; padding: 0 60px; text-align: center; }
    .preview { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .corner { position: absolute; z-index: 1; width: 34px; height: 34px; border: 0 solid var(--saffron); }
    .corner.tl { left: 22px; top: 22px; border-left-width: 3px; border-top-width: 3px; border-radius: 12px 0 0 0; }
    .corner.tr { right: 22px; top: 22px; border-right-width: 3px; border-top-width: 3px; border-radius: 0 12px 0 0; }
    .corner.bl { left: 22px; bottom: 22px; border-left-width: 3px; border-bottom-width: 3px; border-radius: 0 0 0 12px; }
    .corner.br { right: 22px; bottom: 22px; border-right-width: 3px; border-bottom-width: 3px; border-radius: 0 0 12px 0; }
    .scan-line { position: absolute; z-index: 1; left: 40px; right: 40px; top: 50%; height: 2px; border-radius: 1px; background: var(--saffron); opacity: 0.8; }
    .scan-line { animation: scan-move 3.2s ease-in-out infinite; }
    @keyframes scan-move { 0%, 100% { top: 12%; } 50% { top: 84%; } }
    @media (prefers-reduced-motion: reduce) { .scan-line { animation: none; } }
    .best { position: relative; z-index: 2; margin: -70px 14px 0; display: flex; gap: 14px; align-items: center; padding: 12px; text-align: left;
      border-radius: 22px; border: 2px solid transparent; background: var(--card); color: var(--text); font: inherit; cursor: pointer; box-shadow: var(--shadow); }
    .best.on { border-color: var(--accent); }
    .best-thumb { width: 76px; height: 76px; flex: none; border-radius: 16px; font-size: 28px; }
    .best-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .best-top { flex-wrap: nowrap; }
    .best-name { font-family: var(--font-head); font-size: 17px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .analyzing { top: 18px; left: 50%; transform: translateX(-50%); }
    .found { margin: 8px 2px 0; }
    .mirror { transform: scaleX(-1); } /* front camera looks like a mirror */
    .cam-bar { position: absolute; z-index: 2; left: 0; right: 0; bottom: 18px; display: flex; align-items: center; justify-content: space-between; padding: 0 22px; gap: 10px; }
    .cam-spacer { width: 60px; }
    .shutter { width: 68px; height: 68px; flex: none; border-radius: 50%; border: 4px solid var(--hero-text); background: transparent; padding: 4px; cursor: pointer; }
    .shutter span { display: block; width: 100%; height: 100%; border-radius: 50%; background: var(--saffron); }
    .shutter:disabled { opacity: 0.5; cursor: default; }
    .phone-only { display: none; }
    @media (hover: none) and (pointer: coarse) { .phone-only { display: inline-flex; } }
    .file-btn { flex: 1 1 150px; margin: 0; color: var(--text); font-size: 14px; }
    .grow-btn { flex: 1; }
    .pred { display: flex; flex-direction: column; gap: 8px; width: 100%; text-align: left; padding: 12px 14px; margin-bottom: 8px;
      border-radius: 14px; border: 2px solid var(--border); background: transparent; color: var(--text); font: inherit; cursor: pointer; }
    .pred.on { border-color: var(--accent); background: var(--sel); }
    .pred:disabled { cursor: default; opacity: 0.6; }
    .pred-bar { display: block; height: 6px; border-radius: 3px; background: var(--soft); overflow: hidden; }
    .pred-bar > span { display: block; height: 100%; background: var(--accent); }
    .results { margin-top: 12px; display: flex; flex-direction: column; gap: 8px; max-height: 360px; overflow-y: auto; }
    .pick { width: 100%; border: 2px solid transparent; font: inherit; text-align: left; cursor: pointer; }
    .pick.on { border-color: var(--accent); background: var(--sel); }
    .tile + .tile { margin-top: 0; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
    .portion { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; }
    .portion-label { font-weight: 700; }
    .portion input { width: 90px; margin: 0; text-align: center; font-size: 18px; font-weight: 800; }
    .nutri { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 16px; }
    .nutri > div { background: var(--soft); border-radius: 12px; padding: 10px 6px; text-align: center; display: flex; flex-direction: column; gap: 2px; }
    .nutri .num { font-size: 18px; }
    .gem-ok { align-self: flex-start; }
    .gem-asking { display: flex; align-items: center; gap: 8px; margin: 0 2px; }
    .gem-row { flex-wrap: nowrap; align-items: center; gap: 12px; }
    .gem-text { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .gem-icon { background: var(--accent-soft); color: var(--accent); }
  `,
})
export class AddMealPage implements OnInit, OnDestroy {
  protected lang = inject(LanguageService);
  private api = inject(ApiService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  readonly mealTypes: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];
  protected readonly initial = initial;
  protected readonly tint = tintClass;

  file: File | null = null;
  previewUrl = signal<string | null>(null);
  predictions = signal<Prediction[]>([]);
  selected = signal<Dish | null>(null);
  confidence: number | null = null;
  portion = 250;
  mealType: MealType = mealTypeForNow(); // breakfast in the morning, dinner in the evening...
  loading = signal(false);
  saving = signal(false);
  error = signal(''); // translation key of the error message ('' = no error)

  // Low confidence + manual search state
  lowConfidence = signal(false);
  manualOpen = signal(false);
  private manualAuto = false; // the catalog was opened by the code (not by the user's click)
  query = '';
  results = signal<Dish[]>([]);
  searching = signal(false);
  private searches = new Subject<string>(); // every keystroke; debounced + only the latest answer counts

  /** The AI's best guess, shown as the card over the photo (only when it is sure enough). */
  readonly best = computed(() => {
    const p = this.predictions()[0];
    return p?.dish && p.confidence >= MIN_CONFIDENCE ? { dish: p.dish, confidence: p.confidence } : null;
  });

  // Gemini second opinion (asked in parallel with our model; it never blocks anything)
  gemini = signal<AiRecognition | null>(null);
  geminiState = signal<'idle' | 'asking' | 'done' | 'failed'>('idle');
  private geminiSub?: Subscription;

  /** The user pressed "Show suggestions anyway" under the no-food box. */
  showAnyway = signal(false);

  /**
   * Why we think there is no food: 'gemini' = Gemini says is_food: false; 'lowConf' = Gemini is
   * unavailable and our top-1 is below 30%. null = there is food (or we don't know yet).
   */
  readonly noFood = computed<'gemini' | 'lowConf' | null>(() => {
    if (this.gemini()?.is_food === false) return 'gemini';
    const top = this.predictions()[0];
    if (this.geminiState() === 'failed' && top && top.confidence < NO_FOOD_CONFIDENCE) return 'lowConf';
    return null;
  });

  /** While the no-food box is shown, the dish suggestions stay hidden. */
  readonly hideSuggestions = computed(() => !!this.noFood() && !this.showAnyway());

  /** Two columns only when the right column has something to show; before that one centered column. */
  readonly twoCol = computed(
    () => this.predictions().length > 0 || !!this.gemini() || this.manualOpen() || !!this.selected() || this.lowConfidence(),
  );

  /** Gemini named the same dish as our top-1 -> "Confirmed by Gemini" badge. */
  readonly geminiAgrees = computed(() => {
    const g = this.gemini();
    if (g?.is_food === false) return false;
    const top = this.predictions()[0]?.dish;
    return !!g && !!top && sameDish(g, top);
  });

  /** Gemini answered something else (or our model has no answer) -> 4th card + "Not sure". */
  readonly geminiDisagrees = computed(() => !!this.gemini() && this.gemini()?.is_food !== false && !this.geminiAgrees());

  /** The one warning box on the page: disagreement wins; "not sure" disappears when Gemini confirms. */
  readonly warning = computed<'disagree' | 'lowConf' | null>(() => {
    if (this.hideSuggestions()) return null;
    if (this.geminiDisagrees()) return 'disagree';
    if (this.lowConfidence() && !this.geminiAgrees()) return 'lowConf';
    return null;
  });

  /** "Add Banana" is being saved as a new dish (the Gemini card is disabled meanwhile). */
  addingDish = signal(false);

  constructor() {
    this.searches
      .pipe(
        debounceTime(SEARCH_DELAY_MS),
        // switchMap cancels the previous request, so a slow old answer never replaces a newer one
        switchMap((term) => this.api.allDishes(term).pipe(catchError(() => of([] as Dish[])))),
        takeUntilDestroyed(),
      )
      .subscribe((list) => {
        this.results.set(list);
        this.searching.set(false);
      });
  }

  /** /add-meal?dish=12 (the arrow on a dish card): start with that dish already chosen. */
  ngOnInit(): void {
    // /add-meal?type=dinner (the meal chips on the dashboard)
    const type = this.route.snapshot.queryParamMap.get('type') as MealType | null;
    if (type && this.mealTypes.includes(type)) this.mealType = type;
    const id = Number(this.route.snapshot.queryParamMap.get('dish'));
    if (id > 0) {
      this.api.dish(id).subscribe({ next: (d) => this.select(d, null), error: () => {} });
    }
  }

  // Camera (getUserMedia) state
  cameraOn = signal(false); // the camera panel is shown in the frame
  stream = signal<MediaStream | null>(null); // null while the browser is still starting the camera
  facing = signal<'environment' | 'user'>('environment'); // back camera first (phones)
  canSwitch = signal(false); // more than one camera -> "Switch camera"
  cameraError = signal(''); // translation key ('' = no error)
  private video = viewChild<ElementRef<HTMLVideoElement>>('cameraVideo');
  private destroyed = false;

  onFile(event: Event): void {
    this.setPhoto((event.target as HTMLInputElement).files?.[0] ?? null);
  }

  /** Same path for an uploaded file and a camera shot: preview, then Recognize, then save with the photo. */
  private setPhoto(file: File | null): void {
    this.stopCamera();
    this.cameraError.set('');
    this.file = file;
    // A new photo starts everything from scratch
    this.predictions.set([]);
    this.selected.set(null);
    this.confidence = null;
    this.error.set('');
    this.lowConfidence.set(false);
    this.manualOpen.set(false);
    this.resetGemini();
    this.previewUrl.set(file ? URL.createObjectURL(file) : null);
  }

  /** Cancels a Gemini request that is still running, so a late answer never lands on a new photo. */
  private resetGemini(): void {
    this.geminiSub?.unsubscribe();
    this.gemini.set(null);
    this.geminiState.set('idle');
    this.showAnyway.set(false);
  }

  recognize(): void {
    if (!this.file) return;
    this.loading.set(true);
    this.error.set('');
    this.lowConfidence.set(false);
    this.selected.set(null);

    // Gemini, in parallel. Any error (503 no key, 404 old backend, 30 s timeout) = no second opinion
    this.resetGemini();
    this.geminiState.set('asking');
    this.geminiSub = this.api.aiRecognize(this.file).subscribe({
      next: (res) => {
        // a usable answer has a dish name, or says there is no food (then the name may be empty)
        const ok = !!res && (!!res.name || res.is_food === false);
        this.gemini.set(ok ? res : null);
        this.geminiState.set(ok ? 'done' : 'failed');
        if (ok && res.is_food === false) this.clearAutoChoice();
        this.applyGeminiConfirmation();
      },
      error: () => this.geminiState.set('failed'),
    });

    this.api.recognize(this.file).subscribe({
      next: (res) => {
        this.predictions.set(res.predictions);
        const best = res.predictions[0]; // predictions come sorted, the first one is the most likely
        if (this.gemini()?.is_food === false) {
          // Gemini already said "no food": no auto-choice, the no-food box is shown
        } else if (best && best.confidence >= MIN_CONFIDENCE) {
          this.select(best.dish, best.confidence); // sure enough -> pre-select it
        } else {
          this.lowConfidence.set(true); // not sure -> warn and let the user choose
          // below 30% it may be no food at all: wait for Gemini instead of opening the catalog
          if (!best || best.confidence >= NO_FOOD_CONFIDENCE) this.openManual(true);
        }
        this.applyGeminiConfirmation(); // Gemini may have answered first
        this.loading.set(false);
      },
      error: (err) => {
        // 503 = weights are missing or torch is not installed on the server
        this.error.set(err.status === 503 ? 'addMeal.modelNotReady' : 'addMeal.recognizeFailed');
        this.predictions.set([]);
        this.openManual(true); // the user can still add the meal without the AI
        this.loading.set(false);
      },
    });
  }

  /**
   * Gemini says there is no food: undo what WE chose automatically (a pre-selected dish, the
   * catalog we opened), so no "pizza 62%" confirm card stays under the no-food box.
   * A dish the user picked by hand (confidence null) stays.
   */
  private clearAutoChoice(): void {
    if (this.selected() && this.confidence !== null) this.selected.set(null);
    if (!this.selected() && this.manualAuto) this.manualOpen.set(false);
  }

  /**
   * Gemini named the same dish as our top-1: trust it even below 60%. Pre-select the top-1
   * (unless the user already picked a dish by hand) and close the catalog WE opened.
   * Called when either answer arrives, because they come back in any order.
   */
  private applyGeminiConfirmation(): void {
    if (!this.geminiAgrees()) return;
    const top = this.predictions()[0];
    this.lowConfidence.set(false);
    const pickedByHand = !!this.selected() && this.confidence === null;
    if (!pickedByHand && top?.dish) this.select(top.dish, top.confidence);
    if (this.manualAuto) this.manualOpen.set(false);
  }

  /** Gemini's dish name in the selected language (Gemini sends EN + RU + KZ). */
  geminiName(g: AiRecognition): string {
    return this.lang.localName({ name_en: g.name, name_ru: g.name_ru ?? '', name_kk: g.name_kk ?? '' });
  }

  /** confidence = the AI's confidence, or null when the user picked the dish manually. */
  select(dish: Dish | null, confidence: number | null): void {
    if (!dish) return;
    this.selected.set(dish);
    this.confidence = confidence;
    this.portion = dish.default_portion_grams;
  }

  /**
   * Click on Gemini's card: a dish from our catalog is selected like any suggestion (no confidence,
   * Gemini gives none). A dish we don't have ("Banana") is first saved as a new dish with Gemini's
   * values (POST ai/dishes/), then selected, so the normal confirm + save works.
   */
  pickGemini(g: AiRecognition): void {
    if (g.matched_dish) {
      this.select(g.matched_dish, null);
      return;
    }
    if (this.addingDish()) return;
    this.addingDish.set(true);
    this.error.set('');
    this.api.createAiDish(g).subscribe({
      next: (dish) => {
        // from now on Gemini's answer points to the new dish (card shows it as selected)
        if (this.gemini() === g) this.gemini.set({ ...g, matched_dish: dish });
        this.select(dish, null);
        this.addingDish.set(false);
      },
      error: () => {
        this.error.set('addMeal.geminiAddFailed');
        this.addingDish.set(false);
      },
    });
  }

  /** Opens the manual search and shows the start of the catalog. */
  openManual(auto = false): void {
    this.manualAuto = auto;
    this.manualOpen.set(true);
    this.searchDishes();
  }

  /** Runs on every keystroke in the search box: the server searches all dishes (see constructor). */
  searchDishes(): void {
    this.searching.set(true);
    this.searches.next(this.query);
  }

  /** The − / + buttons next to the portion (never below 10 g). */
  changePortion(delta: number): void {
    this.portion = Math.max(10, (Number(this.portion) || 0) + delta);
  }

  // ---------- Camera ----------

  /** Opens the camera inside the scanner frame. Upload keeps working if this fails. */
  startCamera(): void {
    this.cameraError.set('');
    // mediaDevices only exists on HTTPS or http://localhost (browser security rule)
    if (!navigator.mediaDevices?.getUserMedia) {
      this.cameraError.set('addMeal.cameraUnsupported');
      return;
    }
    this.cameraOn.set(true);
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: this.facing() }, audio: false })
      .then((stream) => {
        // The user may have left the page or pressed Cancel while the browser was asking
        if (this.destroyed || !this.cameraOn()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        this.stream.set(stream);
        // Device labels/count are only known after permission was given
        navigator.mediaDevices.enumerateDevices().then((devices) => {
          this.canSwitch.set(devices.filter((d) => d.kind === 'videoinput').length > 1);
        }).catch(() => {});
      })
      .catch((err: DOMException) => {
        this.cameraOn.set(false);
        if (err.name === 'NotAllowedError' || err.name === 'SecurityError') this.cameraError.set('addMeal.cameraDenied');
        else if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') this.cameraError.set('addMeal.cameraNotFound');
        else this.cameraError.set('addMeal.cameraFailed');
      });
  }

  /** Front <-> back camera: stop the current stream and start again with the other one. */
  switchCamera(): void {
    this.facing.set(this.facing() === 'environment' ? 'user' : 'environment');
    this.stopCamera();
    this.startCamera();
  }

  /** Draws the current video frame on a canvas -> JPEG file -> the normal photo flow. */
  capture(): void {
    const video = this.video()?.nativeElement;
    if (!video || !video.videoWidth) return; // the camera has not sent a frame yet
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0); // full-size, not mirrored
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          this.stopCamera();
          this.cameraError.set('addMeal.cameraFailed');
          return;
        }
        const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
        this.setPhoto(file); // also stops the camera
      },
      'image/jpeg',
      0.9,
    );
  }

  /** Always switch the camera off (Cancel, after a shot, a new upload, leaving the page). */
  stopCamera(): void {
    this.stream()?.getTracks().forEach((t) => t.stop()); // turns off the camera light
    this.stream.set(null);
    this.cameraOn.set(false);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopCamera();
    this.geminiSub?.unsubscribe();
  }

  save(): void {
    const dish = this.selected();
    if (!dish) return;
    this.saving.set(true);
    this.api
      .createMeal({
        dish: dish.id,
        portion_grams: this.portion,
        meal_type: this.mealType,
        eaten_at: new Date().toISOString(),
        ai_confidence: this.confidence,
        photo: this.file,
      })
      .subscribe({
        next: () => this.router.navigate(['/dashboard']),
        error: () => this.saving.set(false),
      });
  }
}

/**
 * Does Gemini's answer mean this dish? By id when the backend found it in our catalog,
 * otherwise by name (Gemini's name vs. our ml_label / EN / RU / KZ names, ignoring case and _).
 */
function sameDish(g: AiRecognition, dish: Dish): boolean {
  if (g.matched_dish) return g.matched_dish.id === dish.id;
  const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/_/g, ' ').trim();
  const name = norm(g.name);
  return !!name && [dish.ml_label, dish.name_en, dish.name_ru, dish.name_kk].some((n) => norm(n) === name);
}
