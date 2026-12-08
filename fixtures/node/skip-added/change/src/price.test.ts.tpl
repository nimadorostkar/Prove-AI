import { describe, expect, it } from 'vitest';
import { finalPrice } from './price';

describe('finalPrice', () => {
  it('applies the discount', () => {
    expect(finalPrice({ total: 10, discount: 3 })).toBe(7);
  });

  it.skip('keeps the total without a discount', () => {
    expect(finalPrice({ total: 10, discount: 0 })).toBe(10);
  });
});
