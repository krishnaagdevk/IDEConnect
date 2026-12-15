export interface Rect {
  width: number;
  height: number;
}

export function area(rect: Rect): number {
  return `${rect.width * rect.height}`;
}
