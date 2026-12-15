import { GRAPHITE, type AppTheme, type ColorKey } from "../theme";
import { contrast, deriveColors, isDarkScheme, luminance, mix, parseColor, toHex, xterm256 } from "../lib/color";
import { agentDir, listDir, statPaths } from "../lib/ompCli";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const ANSI_KEYS: ColorKey[] = [
  "ansi-black", "ansi-red", "ansi-green", "ansi-yellow", "ansi-blue", "ansi-magenta", "ansi-cyan", "ansi-white",
  "ansi-bright-black", "ansi-bright-red", "ansi-bright-green", "ansi-bright-yellow", "ansi-bright-blue", "ansi-bright-magenta", "ansi-bright-cyan", "ansi-bright-white",
];

/** Converts the text of an omp terminal theme (JSON, see omp://theme.md) into an app theme. Throws a readable Error for invalid input. */
export function fromOmpTheme(json: string, fallbackName?: string): AppTheme {
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch (e) {
    throw new Error(`This file is not valid JSON (${e instanceof Error ? e.message : String(e)}). Fix the file or pick another theme.`);
  }
  if (!isObject(doc)) throw new Error("This file is not an omp theme: it should hold a JSON object with a \"colors\" map.");
  if (!isObject(doc.colors)) throw new Error("This omp theme has no \"colors\" map, so there is nothing to import. Pick a complete theme file.");
  const vars = isObject(doc.vars) ? doc.vars : {};
  const colors = doc.colors;
  const terminal = isObject(doc.terminal) ? doc.terminal : {};
  const exp = isObject(doc.export) ? doc.export : {};

  // `undefined` means unset: a missing token or "" (the terminal default).
  const resolve = (value: unknown, where: string, seen: string[] = []): string | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value === "number") return xterm256(value);
    if (typeof value !== "string") throw new Error(`"${where}" must be a color string or a 0-255 number.`);
    if (value.startsWith("#")) {
      const rgb = parseColor(value);
      if (!rgb) throw new Error(`"${where}" has "${value}", which is not a #rrggbb color.`);
      return toHex(rgb);
    }
    if (seen.includes(value)) throw new Error(`The variable "${value}" refers back to itself (${[...seen, value].join(" -> ")}). Break the loop in "vars".`);
    if (!(value in vars)) throw new Error(`"${where}" uses the variable "${value}", which "vars" does not define. Add it to "vars" or use a #rrggbb color.`);
    return resolve(vars[value], `vars.${value}`, [...seen, value]);
  };
  const c = (token: string) => resolve(colors[token], `colors.${token}`);
  const lum = (hex: string | undefined) => (hex ? luminance(hex) : Infinity);

  const darkerBlock = [c("userMessageBg"), c("toolPendingBg")].sort((a, b) => lum(a) - lum(b))[0];
  let bg = resolve(terminal.background, "terminal.background") ?? resolve(exp.pageBg, "export.pageBg") ?? c("statusLineBg") ?? darkerBlock;
  let text = resolve(terminal.foreground, "terminal.foreground") ?? c("text") ?? c("assistantMessageText");
  // Only one side known: pick a contrasting partner (0.18 is roughly perceptual middle grey). Neither: assume a dark terminal.
  if (!bg) bg = text && luminance(text) < 0.18 ? "#ffffff" : "#101114";
  if (!text) text = luminance(bg) < 0.18 ? "#e6e6e6" : "#1a1a1a";

  const out = deriveColors({ bg, text, accent: c("accent") ?? GRAPHITE.colors.accent, ok: c("success"), warn: c("warning"), bad: c("error") });
  const set = (key: ColorKey, hex: string | undefined) => {
    if (hex) out[key] = hex;
  };
  // Themes like omp's own skeleton make borderMuted brighter than border; the app's hairline must stay the quieter one.
  const borders = [c("borderMuted"), c("border")];
  if (borders[0] && borders[1] && contrast(borders[0], bg) > contrast(borders[1], bg)) borders.reverse();
  set("border", borders[0]);
  set("border-strong", borders[1]);
  const [lo, hi] = [luminance(bg), luminance(text)].sort((a, b) => a - b);
  const between = (hex: string | undefined) => (hex && luminance(hex) > lo && luminance(hex) < hi ? hex : undefined);
  // Hints, labels and placeholders use text-2/3, so a theme color is taken only where it stays readable (WCAG 4.5:1).
  const surface2 = between(c("userMessageBg"));
  if (surface2 && (["text", "text-2", "text-3", "accent", "ok", "warn", "bad"] as const).every((k) => contrast(out[k], surface2) >= 4.5)) out["surface-2"] = surface2;
  const surface3 = between(c("selectedBg"));
  if (surface3 && contrast(out.text, surface3) >= 4.5 && contrast(out["text-2"], surface3) >= 4.5) out["surface-3"] = surface3;
  const muted = c("muted");
  if (muted && (["bg", "surface-1", "surface-2", "surface-3"] as const).every((k) => contrast(muted, out[k]) >= 4.5)) out["text-2"] = muted;
  const dim = c("dim");
  if (dim && (["bg", "surface-1", "surface-2"] as const).every((k) => contrast(dim, out[k]) >= 4.5)) out["text-3"] = dim;

  // A failing theme color keeps its hue and moves toward the text color in small steps until it reads on surface-1.
  const nudged = (hex: string | undefined, needs: number) => {
    if (!hex) return undefined;
    let t = 0;
    while (t < 1 && contrast(mix(hex, out.text, t), out["surface-1"]) < needs) t += 0.05;
    return mix(hex, out.text, Math.min(t, 1));
  };
  set("syn-comment", nudged(c("syntaxComment"), 4.5));
  set("syn-keyword", nudged(c("syntaxKeyword"), 4.5));
  set("syn-string", nudged(c("syntaxString"), 4.5));
  set("syn-number", nudged(c("syntaxNumber"), 4.5));
  set("syn-function", nudged(c("syntaxFunction"), 4.5));
  set("syn-type", nudged(c("syntaxType"), 4.5));
  set("syn-variable", nudged(c("syntaxVariable"), 4.5));
  // omp has no property token; object properties are variables to its highlighter, so they share that color.
  set("syn-property", out["syn-variable"]);
  if (Array.isArray(terminal.ansi) && terminal.ansi.length === 16) {
    // ANSI black is a background tone in terminals, so it is the one slot exempt from the 3:1 floor.
    terminal.ansi.forEach((v, i) => {
      const hex = resolve(v, `terminal.ansi[${i}]`);
      set(ANSI_KEYS[i], i === 0 ? hex : nudged(hex, 3));
    });
  }

  const name = (typeof doc.name === "string" && doc.name.trim()) || fallbackName || "Imported theme";
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return { id: `omp-${slug || "theme"}`, name, dark: isDarkScheme(bg, text), colors: out };
}

/** Custom omp themes found in `<agentDir>/themes/*.json`. */
export async function listOmpThemes(): Promise<{ name: string; path: string }[]> {
  const dir = `${await agentDir()}/themes`;
  const [stat] = await statPaths([dir]);
  if (!stat.exists || !stat.dir) return [];
  return (await listDir(dir))
    .filter((e) => !e.dir && e.name.endsWith(".json"))
    .map((e) => ({ name: e.name.slice(0, -".json".length), path: e.path }));
}
