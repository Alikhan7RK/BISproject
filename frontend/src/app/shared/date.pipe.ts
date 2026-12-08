import { Pipe, PipeTransform, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';

/**
 * Dates with words ("Monday, 7 December", "7 Dec") in the selected language.
 * We do NOT use Intl/DatePipe for these: browsers have no Kazakh month names
 * (Chrome showed "M12 7, Mon"). The words come from the "date" section of the i18n files.
 * Only-digit dates (dd.MM.yyyy, HH:mm) can still use Angular's DatePipe.
 */
export type DateStyle = 'long' | 'short';

export function formatDate(translate: TranslateService, date: Date, style: DateStyle): string {
  const months = style === 'long' ? 'date.months' : 'date.monthsShort';
  const text: string = translate.instant(`date.${style}`, {
    day: date.getDate(),
    month: translate.instant(`${months}.${date.getMonth() + 1}`),
    weekday: translate.instant(`date.weekdays.${date.getDay()}`),
  });
  return text.charAt(0).toUpperCase() + text.slice(1); // RU/KZ words start lower-case
}

/**
 * {{ someDate | localDate: 'long' }}. Impure, so it re-renders after the language changes
 * (and once the language file has finished loading).
 */
@Pipe({ name: 'localDate', pure: false })
export class LocalDatePipe implements PipeTransform {
  private translate = inject(TranslateService);

  transform(value: Date | string | null | undefined, style: DateStyle = 'long'): string {
    if (!value) return '';
    return formatDate(this.translate, typeof value === 'string' ? new Date(value) : value, style);
  }
}
