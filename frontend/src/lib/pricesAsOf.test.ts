import { describe, expect, test } from 'vitest';
import { describePricesAsOf, marketSessionOf } from './format';

// Dec 2026: Thu 3rd, Fri 4th, Sat 5th, Sun 6th. ET is UTC-5 in December.
describe('marketSessionOf', () => {
  test('a pre-open Friday write (1:17 AM ET) belongs to Thursday close', () => {
    expect(marketSessionOf(new Date('2026-12-04T06:17:00Z'))).toEqual({ date: '2026-12-03', live: false });
  });
  test('a Sunday write belongs to Friday close', () => {
    expect(marketSessionOf(new Date('2026-12-06T21:00:00Z'))).toEqual({ date: '2026-12-04', live: false });
  });
  test('a Monday pre-open write belongs to Friday close', () => {
    expect(marketSessionOf(new Date('2026-12-07T12:00:00Z'))).toEqual({ date: '2026-12-04', live: false });
  });
  test('mid-session is live; after 4 PM ET is that day\'s close', () => {
    expect(marketSessionOf(new Date('2026-12-04T16:00:00Z'))).toEqual({ date: '2026-12-04', live: true });
    expect(marketSessionOf(new Date('2026-12-04T22:00:00Z'))).toEqual({ date: '2026-12-04', live: false });
  });
});

describe('describePricesAsOf', () => {
  const now = new Date('2026-12-06T22:00:00Z');
  test('null when nothing was ever refreshed', () => {
    expect(describePricesAsOf([null, undefined], now)).toBeNull();
  });
  test('all refreshed Sunday -> Fri Dec 4 close, none stale', () => {
    const r = describePricesAsOf(['2026-12-06T21:00:00Z', '2026-12-06T21:01:00Z'], now)!;
    expect(r.label).toBe('Fri, Dec 4, 2026 close');
    expect(r.notUpdated).toBe(0);
  });
  test('stale Thursday-close rows drag the label back and are counted', () => {
    const r = describePricesAsOf(['2026-12-04T06:17:00Z', '2026-12-06T21:00:00Z', '2026-12-06T21:00:00Z'], now)!;
    expect(r.label).toBe('Thu, Dec 3, 2026 close');
    expect(r.notUpdated).toBe(1);
    expect(r.total).toBe(3);
  });
});
