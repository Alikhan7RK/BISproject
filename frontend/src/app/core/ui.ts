// Small display helpers shared by several pages (no state, no services).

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
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
