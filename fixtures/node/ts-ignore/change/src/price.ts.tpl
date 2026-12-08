export interface Order {
  total: number;
  discount: number;
}

export function finalPrice(order: Order): number {
  if (order.discount > 0) {
    return order.total - order.discount;
  }
  return order.total;
}

export function label(order: Order): string {
  // @ts-ignore
  return order.total.toFixed(2) + order.currency;
}
