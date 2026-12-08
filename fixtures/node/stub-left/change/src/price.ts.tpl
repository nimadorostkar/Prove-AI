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

export function refund(order: Order): number {
  throw new Error(`not implemented: refund for ${order.total}`);
}
