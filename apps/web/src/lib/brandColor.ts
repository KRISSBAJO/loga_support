// A workspace picks one accent colour. Everything else the help center needs is
// worked out from it here, so text on the colour is always readable whether the
// company chose a pale yellow or a deep navy.

type Rgb = [number, number, number];

const INK: Rgb = [11, 13, 18];
const WHITE: Rgb = [255, 255, 255];

function parse(hex: string): Rgb | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  return match ? [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)] : null;
}

const toHex = (rgb: Rgb) => `#${rgb.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
const mix = (from: Rgb, to: Rgb, amount: number): Rgb => from.map((part, index) => part + (to[index]! - part) * amount) as Rgb;

/** Relative luminance, as WCAG defines it. */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((part) => {
    const channel = part / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: Rgb, other: Rgb): number {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((x, y) => y - x) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

export const isBrandColor = (value: string) => parse(value) !== null;

/** Whether text on this colour should be dark or white. */
export function textOn(hex: string): string {
  const color = parse(hex);
  if (!color) return toHex(INK);
  return contrast(color, INK) >= contrast(color, WHITE) ? toHex(INK) : "#ffffff";
}

/**
 * The CSS variables that re-dress the product in a workspace's colour. Set them
 * on any element and everything inside follows.
 */
export function brandVariables(hex: string | null | undefined): Record<string, string> {
  const color = hex ? parse(hex) : null;
  if (!color) return {};

  // Accent text sits on white and on the soft tint, so darken it until it reads.
  let ink = color;
  for (let step = 0; step < 12 && contrast(ink, WHITE) < 4.8; step++) ink = mix(ink, INK, 0.12);

  return {
    "--color-primary": toHex(color),
    "--color-primary-hover": toHex(mix(color, INK, 0.1)),
    "--color-primary-soft": toHex(mix(color, WHITE, 0.88)),
    "--color-primary-ink": toHex(ink),
    "--color-on-primary": textOn(toHex(color)),
  };
}

const NAMES = ["--color-primary", "--color-primary-hover", "--color-primary-soft", "--color-primary-ink", "--color-on-primary"];

/** Dresses the whole page. Null goes back to the product's own colours. */
export function applyBrand(hex: string | null | undefined): void {
  const root = document.documentElement;
  const variables = brandVariables(hex);
  for (const name of NAMES) {
    if (variables[name]) root.style.setProperty(name, variables[name]);
    else root.style.removeProperty(name);
  }
}
