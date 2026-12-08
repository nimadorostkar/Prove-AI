export interface Order {
  total: number;
  discount: number;
}

export function finalPrice(order: Order): number {
  if (order.discountRate > 0) {
    return order.total - order.discount;
  }
  return order.total;
}
