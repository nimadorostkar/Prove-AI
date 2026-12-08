export function parseQuantity(text: string): number {
  try {
    return JSON.parse(text) as number;
  } catch {}
  return 0;
}
