// Small display helpers shared by several pages (no state, no services).

import type { MealType } from './models';

/** The meal that fits the current time: morning breakfast, midday lunch, evening dinner, else snack. */
export function mealTypeForNow(now = new Date()): MealType {
  const h = now.getHours();
  if (h >= 5 && h < 11) return 'breakfast';
  if (h >= 11 && h < 16) return 'lunch';
  if (h >= 17 && h < 22) return 'dinner';
  return 'snack';
}

/** CSS class with a soft background tint for a dish tile; the same id always gets the same tint. */
export function tintClass(id: number): string {
  return `tint-${(Math.abs(id) % 6) + 1}`;
}

/** First letter of a name in upper case, for tiles and avatars without a picture. */
export function initial(name: string | null | undefined): string {
  return (name ?? '').trim().charAt(0).toUpperCase() || '?';
}

/** "YYYY-MM-DD" of today in the browser's time zone (toISOString() would give the UTC date). */
export function localToday(): string {
  return dayString(new Date());
}

/** "YYYY-MM-DD" of any Date in the browser's time zone. */
export function dayString(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local "YYYY-MM-DD" of an API timestamp (eaten_at), so meals are grouped by the user's day. */
export function localDay(iso: string): string {
  return dayString(new Date(iso));
}

/** "YYYY-MM-DD" of the day `days - 1` days before today: the first day of a "last N days" period. */
export function periodStart(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - (days - 1));
  return dayString(d);
}

/** Stroke icon (24x24) for "Messages": two speech bubbles. Used in the side menu and the profile list. */
export const MESSAGES_ICON = 'M3 4h12v9H7l-4 3zM18 8h3v11l-3-2.5h-7V14';

/** Same time format for chat bubbles and thread lists: "14:05" today, "07.12 14:05" earlier. */
export function chatTimeFormat(iso: string): string {
  return dayString(new Date(iso)) === localToday() ? 'HH:mm' : 'dd.MM HH:mm';
}
