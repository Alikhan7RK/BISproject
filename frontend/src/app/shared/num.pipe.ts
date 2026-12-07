import { Pipe, PipeTransform, inject } from '@angular/core';

import { LanguageService } from '../core/language.service';
import { Lang } from '../core/models';

// Number format of each UI language: EN 2,000 · RU/KZ 2 000
export const NUMBER_LOCALES: Record<Lang, string> = { en: 'en-US', ru: 'ru-RU', kk: 'kk-KZ' };

// Intl.NumberFormat is slow to create, so we keep one per language + number of decimals
const cache = new Map<string, Intl.NumberFormat>();

/** Formats a number for the current UI language. Used by the pipe and by code (e.g. the chart). */
export function formatNumber(value: number | string | null | undefined, lang: Lang, digits = 0): string {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value); // the API sends DecimalFields as strings ("371.0")
  if (!Number.isFinite(n)) return String(value);
  const key = `${lang}:${digits}`;
  let fmt = cache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(NUMBER_LOCALES[lang], { maximumFractionDigits: digits });
    cache.set(key, fmt);
  }
  return fmt.format(n);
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
