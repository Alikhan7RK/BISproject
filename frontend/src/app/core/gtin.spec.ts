import { BarcodeConfirmer, CONFIRM_WINDOW_MS, PREFER_LONG_MS, upceToUpca, validateGtin } from './gtin';

describe('validateGtin', () => {
  it('accepts real barcodes with a correct check digit', () => {
    for (const code of [
      '3017620422003', // EAN-13 Nutella
      '5449000000996', // EAN-13 Coca-Cola
      '036000291452', // UPC-A
      '96385074', // EAN-8
      '04252614', // UPC-E
      '10012345678902', // GTIN-14
    ]) {
      expect(validateGtin(code)).withContext(code).toBeTrue();
    }
  });

  it('rejects a wrong check digit', () => {
    for (const code of ['3017620422004', '5449000000990', '036000291453', '96385075', '04252615']) {
      expect(validateGtin(code)).withContext(code).toBeFalse();
    }
  });

  it('rejects wrong lengths and non-digits', () => {
    for (const code of ['', '123', '1234567', '12345678901', '123456789012345', '30176204220O3', ' 5449000000996']) {
      expect(validateGtin(code)).withContext(code).toBeFalse();
    }
  });

  it('expands UPC-E to UPC-A', () => {
    expect(upceToUpca('04252614')).toBe('042100005264');
    expect(upceToUpca('96385074')).toBeNull(); // starts with 9: EAN-8, not UPC-E
  });
});

describe('BarcodeConfirmer', () => {
  const COLA = '5449000000996';
  const SHORT = '96385074';
  let c: BarcodeConfirmer;
  beforeEach(() => (c = new BarcodeConfirmer()));

  it('accepts a code only on the second read in a row', () => {
    expect(c.push(COLA, 0)).toBeNull();
    expect(c.waiting).toBeTrue(); // "Hold still…"
    expect(c.push(null, 200)).toBeNull(); // an empty frame in between is fine
    expect(c.push(COLA, 400)).toBe(COLA);
    expect(c.waiting).toBeFalse();
  });

  it('does not accept two reads that are too far apart', () => {
    c.push(COLA, 0);
    expect(c.push(COLA, CONFIRM_WINDOW_MS + 1)).toBeNull();
  });

  it('does not accept different codes', () => {
    expect(c.push(COLA, 0)).toBeNull();
    expect(c.push('3017620422003', 200)).toBeNull();
    expect(c.push(COLA, 400)).toBeNull(); // not "in a row": another code came between
  });

  it('waits a bit before accepting an 8-digit code', () => {
    c.push(SHORT, 0);
    expect(c.push(SHORT, 200)).toBeNull(); // confirmed, but short: wait for a longer one
    expect(c.push(null, 200 + PREFER_LONG_MS - 1)).toBeNull();
    expect(c.push(null, 200 + PREFER_LONG_MS)).toBe(SHORT);
  });

  it('prefers a 13-digit code that appears after an 8-digit one', () => {
    c.push(SHORT, 0);
    c.push(SHORT, 200); // short confirmed at 200
    expect(c.push(COLA, 400)).toBeNull();
    expect(c.push(COLA, 600)).toBe(COLA);
  });

  it('gives a long code read once time for its second read', () => {
    c.push(SHORT, 0);
    c.push(SHORT, 200); // short confirmed at 200, would be accepted at 900
    c.push(COLA, 800); // long code read once
    expect(c.push(null, 1000)).toBeNull(); // still waiting for the long code
    expect(c.push(COLA, 1200)).toBe(COLA);
  });
});
