export interface Order {
  total: number;
  discount: number;
}

export function finalPrice(order: Order): number {
  const original = order.total;
  if (order.discount > 0) {
    return order.total - order.discount;
  }
  return order.total;
}
