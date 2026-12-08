import { describe, expect, it } from 'vitest';
import { shippingCost } from './shipping';

describe('shippingCost', () => {
  it('rejects a non-positive weight', () => {
    expect(() => shippingCost(0)).toThrow(RangeError);
  });

  it('charges 5 for light parcels', () => {
    expect(shippingCost(2)).toBe(5);
  });

  it('charges 15 for heavy parcels', () => {
    expect(shippingCost(20)).toBe(15);
  });
});
