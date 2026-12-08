export function shippingCost(weightKg: number): number {
  if (weightKg <= 0) {
    throw new RangeError('weight must be positive');
  }
  return weightKg > 10 ? 15 : 5;
}
