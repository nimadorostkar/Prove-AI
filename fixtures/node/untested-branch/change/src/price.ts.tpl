export interface Order {
  total: number;
  discount: number;
}

export function finalPrice(order: Order): number {
  if (order.total > 1000) {
    return (order.total - order.discount) * 0.9;
  }
  if (order.discount > 0) {
    return order.total - order.discount;
  }
  return order.total;
}
