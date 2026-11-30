/** Контраст WCAG: чистая функция, без DOM. */

/** #RGB или #RRGGBB → три канала 0–1. Без # — тоже принимается; иначе NaN. */
function channels(hex: string): [number, number, number] {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(value)) return [Number.NaN, Number.NaN, Number.NaN];
  const full = value.length === 3 ? value.replace(/./g, (c) => c + c) : value;
  const n = Number.parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Относительная яркость по WCAG 2.x: канал → линейное значение → взвешенная сумма. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = channels(hex);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return Number.NaN;
  const linear = (v: number): number => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Отношение контраста двух цветов: от 1 (одинаковые) до 21 (чёрный и белый). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  if (Number.isNaN(la) || Number.isNaN(lb)) return Number.NaN;
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}
