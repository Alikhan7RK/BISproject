import { Pipe, PipeTransform, inject } from '@angular/core';

import { LanguageService } from '../core/language.service';
import { Lang } from '../core/models';

// Number format of each UI language: EN 2,000 · RU/KZ 2 000
export const NUMBER_LOCALES: Record<Lang, string> = { en: 'en-US', ru: 'ru-RU', kk: 'kk-KZ' };

// Intl.NumberFormat is slow to create, so we keep one per number of decimals
const cache = new Map<number, Intl.NumberFormat>();
const NBSP = ' '; // no-break space: "2 730" never breaks over two lines

/**
 * Formats a number for the current UI language. Used by the pipe and by code (e.g. the chart).
 *
 * We do NOT ask the browser for the ru-RU / kk-KZ format: some browsers ship without that locale
 * data and silently fall back to English ("2,730" in the KZ interface). en-US always exists, so we
 * format in en-US and swap the separators ourselves: RU/KZ use a space for thousands and a comma
 * for decimals (2 730 · 2,5).
 */
export function formatNumber(value: number | string | null | undefined, lang: Lang, digits = 0): string {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value); // the API sends DecimalFields as strings ("371.0")
  if (!Number.isFinite(n)) return String(value);
  let fmt = cache.get(digits);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: digits });
    cache.set(digits, fmt);
  }
  const en = fmt.format(n); // "2,730.5"
  if (lang === 'en') return en;
  // "," -> space and "." -> "," in one pass (two replaces in a row would mix them up)
  return en.replace(/[,.]/g, (c) => (c === ',' ? NBSP : ','));
}

/**
 * {{ value | num }}: no ".0" (371 instead of 371.0), thousands separators of the current
 * language. {{ value | num: 1 }} keeps up to one decimal (75.5 kg).
 * Not pure, so the text changes right away when the user switches EN / RU / KZ.
 */
@Pipe({ name: 'num', pure: false })
export class NumPipe implements PipeTransform {
  private lang = inject(LanguageService);

  transform(value: number | string | null | undefined, digits = 0): string {
    return formatNumber(value, this.lang.current(), digits);
  }
}
