import { Component, input } from '@angular/core';

/**
 * NutriScan logo: the small qoshqar müiz (ram's horn) mark in a green circle + the name.
 * The mark is the same path as in docs/design/Main.dc.html. Colours come from CSS variables,
 * so it follows the light/dark theme.
 */
@Component({
  selector: 'app-logo',
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 100 100" aria-hidden="true">
      <circle class="bg" cx="50" cy="50" r="50" />
      <path class="horn" d="M50 74c0-16-11-27-21-22-8 4-5 16 4 14 6-1 6-9 1-8M50 74c0-16 11-27 21-22 8 4 5 16-4 14-6-1-6-9-1-8" />
    </svg>
    @if (showName()) { <span class="name">NutriScan</span> }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 10px; color: var(--text); }
    .bg { fill: var(--accent); }
    .horn { fill: none; stroke: var(--on-accent); stroke-width: 6; stroke-linecap: round; }
    .name { font-family: var(--font-head); font-weight: 800; font-size: 21px; letter-spacing: -0.3px; }
  `,
})
export class Logo {
  size = input(34);
  showName = input(true);
}
