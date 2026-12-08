/**
 * Barcode numbers (GTIN): check digit validation + the "read it twice" rule of the live scanner.
 * No Angular here: plain functions, tested in gtin.spec.ts. The backend has the same check
 * (validate_gtin in backend/nutrition/barcode.py).
 */

/** GS1 check digit (EAN-8, UPC-A, EAN-13, GTIN-14): weights 3,1,3,1... from the right, without the check digit. */
function mod10Ok(code: string): boolean {
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  const total = digits.reverse().reduce((sum, d, i) => sum + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (total % 10)) % 10 === check;
}

/** 8-digit UPC-E (small packages) -> 12-digit UPC-A, or null if the code is not UPC-E. */
export function upceToUpca(code: string): string | null {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const ns = code[0];
  const d = code.slice(1, 7);
  const check = code[7];
  const last = d[5];
  let body: string;
  if ('012'.includes(last)) body = d.slice(0, 2) + last + '0000' + d.slice(2, 5);
  else if (last === '3') body = d.slice(0, 3) + '00000' + d.slice(3, 5);
  else if (last === '4') body = d.slice(0, 4) + '00000' + d[4];
  else body = d.slice(0, 5) + '0000' + last;
  return ns + body + check;
}

/**
 * True if `code` is a real product barcode: EAN-13, EAN-8, UPC-A, UPC-E (or GTIN-14) with a correct
 * check digit. One wrong digit always fails, so most misreads of the camera are thrown away.
 */
export function validateGtin(code: string): boolean {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  if (mod10Ok(code)) return true;
  const upca = upceToUpca(code); // an 8-digit code may also be UPC-E (its check digit is UPC-A's)
  return !!upca && mod10Ok(upca);
}

/** The same valid code must be read twice within this time before we accept it. */
export const CONFIRM_WINDOW_MS = 1500;
/** After an 8-digit code is confirmed, look this long for a 12/13-digit one (big codes misread less). */
export const PREFER_LONG_MS = 700;

/**
 * The live camera's "read it twice" rule. Feed it the result of every frame (null = nothing read):
 *  - a code is accepted only when the SAME code is read in 2 reads in a row, within 1.5 s;
 *  - an 8-digit code (EAN-8 / UPC-E, often a misread of a bigger code) waits 700 ms more, and a
 *    12/13-digit code that shows up meanwhile wins.
 */
export class BarcodeConfirmer {
  private last: { code: string; at: number } | null = null; // the last read, waiting for a second one
  private short: { code: string; at: number } | null = null; // a confirmed 8-digit code, waiting for a longer one

  /** Returns the accepted code, or null (keep scanning). `now` = time in ms (performance.now()). */
  push(code: string | null, now: number): string | null {
    if (code) {
      const twice = !!this.last && this.last.code === code && now - this.last.at <= CONFIRM_WINDOW_MS;
      this.last = { code, at: now };
      if (twice) {
        if (code.length > 8) return this.accept(code);
        this.short ??= { code, at: now };
      }
    } else if (this.last && now - this.last.at > CONFIRM_WINDOW_MS) {
      this.last = null; // too old to count as "in a row"
    }

    if (this.short && now - this.short.at >= PREFER_LONG_MS) {
      // a long code read once is still waiting for its second read: give it until its window ends
      const longPending = !!this.last && this.last.code.length > 8 && now - this.last.at <= CONFIRM_WINDOW_MS;
      if (!longPending) return this.accept(this.short.code);
    }
    return null;
  }

  /** Something was read once and we wait for the second read ("Hold still…"). */
  get waiting(): boolean {
    return !!this.last || !!this.short;
  }

  reset(): void {
    this.last = null;
    this.short = null;
  }

  private accept(code: string): string {
    this.reset();
    return code;
  }
}
