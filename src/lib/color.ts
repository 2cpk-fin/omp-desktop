import type { AppTheme, ColorKey } from "../theme";

export type RGB = [number, number, number];

/** Parses `#rgb`, `#rrggbb` or `rgb(r g b)` / `rgb(r, g, b)`; `null` for anything else. */
export function parseColor(input: string): RGB | null {
  const s = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16)) as RGB;
  m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16)) as RGB;
  m = /^rgb\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})\s*\)$/.exec(s);
  if (!m) return null;
  const rgb = [+m[1], +m[2], +m[3]] as RGB;
  return rgb.every((v) => v <= 255) ? rgb : null;
}

export function toHex(rgb: RGB): string {
  return "#" + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
}

const rgbOf = (c: string): RGB => parseColor(c) ?? [0, 0, 0];

/** `a` moved `t` (0..1) of the way to `b`, as `#rrggbb`. */
export function mix(a: string, b: string, t: number): string {
  const x = rgbOf(a), y = rgbOf(b);
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as RGB);
}

/** WCAG relative luminance, 0..1. */
export function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1..21. */
export function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const BASE16 = ["#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd", "#e5e5e5", "#7f7f7f", "#ff0000", "#00ff00", "#ffff00", "#5c5cff", "#ff00ff", "#00ffff", "#ffffff"];
const CUBE = [0, 95, 135, 175, 215, 255];

/** The xterm 256-color palette entry as `#rrggbb`. */
export function xterm256(index: number): string {
  const i = Math.max(0, Math.min(255, Math.floor(index)));
  if (i < 16) return BASE16[i];
  if (i >= 232) {
    const v = 8 + 10 * (i - 232);
    return toHex([v, v, v]);
  }
  const n = i - 16;
  return toHex([CUBE[Math.floor(n / 36)], CUBE[Math.floor(n / 6) % 6], CUBE[n % 6]]);
}

/** One rule for the whole app: a theme is dark when its background is darker than its text. */
export function isDarkScheme(bg: string, text: string): boolean {
  return luminance(bg) < luminance(text);
}

/** The `--*-soft` badge background: `color` at 12 % over `surface`, as tokens.css mixes it. */
const softTint = (surface: string, color: string) => mix(surface, color, 0.12);

/** Lowest contrast of `fg` on `bgs`, and on its own soft tint over `tintOver` when given. */
function minContrast(fg: string, bgs: string[], tintOver?: string): number {
  const all = tintOver ? [...bgs, softTint(tintOver, fg)] : bgs;
  return Math.min(...all.map((b) => contrast(fg, b)));
}

/** `fg` moved toward `target` in small steps until it reaches `ratio` on every one of `bgs`; black or white as a last resort. */
function ensure(fg: string, bgs: string[], ratio: number, target: string, tintOver?: string): string {
  for (let t = 0; t <= 1.0001; t += 0.04) {
    const c = mix(fg, target, t);
    if (minContrast(c, bgs, tintOver) >= ratio) return c;
  }
  return minContrast("#ffffff", bgs, tintOver) >= minContrast("#000000", bgs, tintOver) ? "#ffffff" : "#000000";
}

/** Text for a filled color: a deep or pale shade of the fill itself, at 4.5:1. */
function onFill(fill: string): string {
  const target = contrast(fill, "#ffffff") >= contrast(fill, "#000000") ? "#ffffff" : "#000000";
  return ensure(mix(fill, target, 0.7), [fill], 4.5, target);
}

/** A complete, readable palette from a background, a text color and an accent. Used for "start from three colors" and for filling keys an imported theme lacks. */
export function deriveColors(seed: { bg: string; text: string; accent: string; ok?: string; warn?: string; bad?: string }): Record<ColorKey, string> {
  const bg = toHex(rgbOf(seed.bg));
  const dark = isDarkScheme(bg, toHex(rgbOf(seed.text)));
  const far = dark ? "#ffffff" : "#000000";
  // Light themes step a little further so panes stay distinct from a near-white page.
  const step = (t: number) => mix(bg, seed.text, dark ? t : t * 1.25);
  const s1 = step(0.025), s2 = step(0.055), s3 = step(0.095), s4 = step(0.14);
  const panes = [bg, s1, s2];
  const text = ensure(toHex(rgbOf(seed.text)), [...panes, s3], 4.5, far);
  const text2 = ensure(mix(text, bg, 0.25), [...panes, s3], 4.5, text);
  const text3 = ensure(mix(text, bg, 0.42), panes, 4.5, text);
  // Accent and status colors are also used as text (links, badges, errors), so they need 4.5:1 like text.
  const accent = ensure(toHex(rgbOf(seed.accent)), panes, 4.5, far, s1);
  const status = (given: string | undefined, onDark: string, onLight: string) =>
    ensure(given ? toHex(rgbOf(given)) : dark ? onDark : onLight, panes, 4.5, far, s1);
  const ok = status(seed.ok, "#81c995", "#1e8e3e");
  const warn = status(seed.warn, "#fdd663", "#b06000");
  const bad = status(seed.bad, "#f28b82", "#d93025");
  const code = (c: string, ratio = 4.5) => ensure(c, [s1], ratio, text);
  const ansi = (c: string) => ensure(c, [s1], 3, text);
  const magenta = mix(bad, accent, 0.5), cyan = mix(ok, accent, 0.5);
  const bright = (c: string) => ansi(mix(c, text, 0.35));
  return {
    bg, "surface-1": s1, "surface-2": s2, "surface-3": s3, "surface-4": s4,
    border: step(0.11), "border-strong": step(0.18),
    text, "text-2": text2, "text-3": text3,
    accent, "accent-hover": mix(accent, far, 0.25), "on-accent": onFill(accent),
    ok, warn, bad, "on-bad": onFill(bad),
    "syn-comment": code(text3), "syn-keyword": code(accent), "syn-string": code(ok), "syn-number": code(warn),
    "syn-function": code(mix(accent, text, 0.5)), "syn-type": code(mix(warn, text, 0.4)), "syn-property": code(mix(bad, text, 0.3)), "syn-variable": code(text2),
    "ansi-black": s3, "ansi-red": ansi(bad), "ansi-green": ansi(ok), "ansi-yellow": ansi(warn), "ansi-blue": ansi(accent),
    "ansi-magenta": ansi(magenta), "ansi-cyan": ansi(cyan), "ansi-white": ansi(text2),
    "ansi-bright-black": ansi(text3), "ansi-bright-red": bright(bad), "ansi-bright-green": bright(ok), "ansi-bright-yellow": bright(warn),
    "ansi-bright-blue": bright(accent), "ansi-bright-magenta": bright(magenta), "ansi-bright-cyan": bright(cyan), "ansi-bright-white": text,
  };
}

const PAIRS: [ColorKey, ColorKey, number][] = [];
for (const fg of ["text", "text-2", "text-3"] as const) for (const bg of ["bg", "surface-1", "surface-2"] as const) PAIRS.push([fg, bg, 4.5]);
PAIRS.push(["text", "surface-3", 4.5], ["text-2", "surface-3", 4.5], ["on-accent", "accent", 4.5], ["on-bad", "bad", 4.5]);
const TINTED = ["accent", "ok", "warn", "bad"] as const;
for (const fg of TINTED) for (const bg of ["bg", "surface-2"] as const) PAIRS.push([fg, bg, 4.5]);
for (const fg of ["syn-comment", "syn-keyword", "syn-string", "syn-number", "syn-function", "syn-type", "syn-property", "syn-variable"] as const)
  PAIRS.push([fg, "surface-1", 4.5]);
for (const c of ["red", "green", "yellow", "blue", "magenta", "cyan", "white"]) PAIRS.push([`ansi-${c}` as ColorKey, "surface-1", 3]);
for (const c of ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]) PAIRS.push([`ansi-bright-${c}` as ColorKey, "surface-1", 3]);

/** Text/background pairs of a theme that fall under WCAG AA, for the editor's warnings. */
export function contrastIssues(theme: AppTheme): { fg: ColorKey; bg: ColorKey; ratio: number; needs: number }[] {
  const out: { fg: ColorKey; bg: ColorKey; ratio: number; needs: number }[] = [];
  const c = theme.colors;
  for (const [fg, bg, needs] of PAIRS) {
    const ratio = contrast(c[fg], c[bg]);
    if (ratio < needs) out.push({ fg, bg, ratio: Math.round(ratio * 100) / 100, needs });
  }
  // Reported as bg "surface-1": the worse of plain surface-1 and the color's own badge tint over it.
  for (const fg of TINTED) {
    const ratio = minContrast(c[fg], [c["surface-1"]], c["surface-1"]);
    if (ratio < 4.5) out.push({ fg, bg: "surface-1", ratio: Math.round(ratio * 100) / 100, needs: 4.5 });
  }
  return out;
}
