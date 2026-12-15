// A theme is a flat map of design tokens. Applying one sets `--<key>` on :root; tokens.css holds the same defaults.
import { useEffect, useSyncExternalStore } from "react";
import { appConfigDir, join } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { deriveColors, isDarkScheme, parseColor, toHex } from "./lib/color";
import { listDir, readText, trashPath, writeText } from "./lib/ompCli";

export const COLOR_KEYS = [
  "bg", "surface-1", "surface-2", "surface-3", "surface-4", "border", "border-strong",
  "text", "text-2", "text-3",
  "accent", "accent-hover", "on-accent",
  "ok", "warn", "bad", "on-bad",
  "syn-comment", "syn-keyword", "syn-string", "syn-number", "syn-function", "syn-type", "syn-property", "syn-variable",
  "ansi-black", "ansi-red", "ansi-green", "ansi-yellow", "ansi-blue", "ansi-magenta", "ansi-cyan", "ansi-white",
  "ansi-bright-black", "ansi-bright-red", "ansi-bright-green", "ansi-bright-yellow", "ansi-bright-blue", "ansi-bright-magenta", "ansi-bright-cyan", "ansi-bright-white",
] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];

export type AppTheme = {
  /** File-safe slug; also the file name of a custom theme. */
  id: string;
  name: string;
  /** Sets `color-scheme`, so native controls and scrollbars match. */
  dark: boolean;
  /** Every key present, each `#rrggbb`. */
  colors: Record<ColorKey, string>;
  /** CSS font-family stacks. Unset keeps the bundled Google Sans Flex / Google Sans Code. */
  fonts?: { ui?: string; mono?: string };
  /** Pixel sizes for --fs-md (interface), --fs-lg (conversation prose) and --fs-code. */
  sizes?: { ui?: number; prose?: number; code?: number };
  /** Corner radius scale: 0 square, 1 default, 1.5 round. Multiplies --r-1..--r-4. */
  radius?: number;
  /** Shipped with the app: cannot be overwritten or deleted, only duplicated. */
  builtin?: boolean;
};

export const COLOR_GROUPS: { id: string; title: string; blurb: string; keys: { key: ColorKey; label: string; hint?: string }[] }[] = [
  {
    id: "surfaces",
    title: "Surfaces",
    blurb: "Backgrounds from the conversation up to hovered and pressed controls, and the lines between them.",
    keys: [
      { key: "bg", label: "Conversation", hint: "The main background" },
      { key: "surface-1", label: "Panes", hint: "Projects, files, terminal, settings nav" },
      { key: "surface-2", label: "Raised", hint: "Buttons, popovers, hovered rows" },
      { key: "surface-3", label: "Selected", hint: "Selected rows, hovered buttons" },
      { key: "surface-4", label: "Pressed", hint: "Pressed buttons, switch tracks, scrollbars" },
      { key: "border", label: "Divider" },
      { key: "border-strong", label: "Control outline" },
    ],
  },
  {
    id: "text",
    title: "Text",
    blurb: "Three levels of emphasis. Each should stay readable on every surface.",
    keys: [
      { key: "text", label: "Primary" },
      { key: "text-2", label: "Secondary" },
      { key: "text-3", label: "Muted", hint: "Hints, placeholders, icons at rest" },
    ],
  },
  {
    id: "accent",
    title: "Accent",
    blurb: "Links, focus rings, the send button and anything switched on.",
    keys: [
      { key: "accent", label: "Accent" },
      { key: "accent-hover", label: "Accent, hovered" },
      { key: "on-accent", label: "Text on accent" },
    ],
  },
  {
    id: "status",
    title: "Status",
    blurb: "Success, warning and error marks.",
    keys: [
      { key: "ok", label: "Success" },
      { key: "warn", label: "Warning" },
      { key: "bad", label: "Error" },
      { key: "on-bad", label: "Text on error" },
    ],
  },
  {
    id: "syntax",
    title: "Code",
    blurb: "Syntax colors in code blocks and the file editor.",
    keys: [
      { key: "syn-comment", label: "Comment" },
      { key: "syn-keyword", label: "Keyword" },
      { key: "syn-string", label: "String" },
      { key: "syn-number", label: "Number" },
      { key: "syn-function", label: "Function" },
      { key: "syn-type", label: "Type" },
      { key: "syn-property", label: "Property and tag" },
      { key: "syn-variable", label: "Variable and punctuation" },
    ],
  },
  {
    id: "terminal",
    title: "Terminal",
    blurb: "The 16 ANSI colors programs print with. The terminal background and text follow Panes and Primary.",
    keys: [
      { key: "ansi-black", label: "Black" },
      { key: "ansi-red", label: "Red" },
      { key: "ansi-green", label: "Green" },
      { key: "ansi-yellow", label: "Yellow" },
      { key: "ansi-blue", label: "Blue" },
      { key: "ansi-magenta", label: "Magenta" },
      { key: "ansi-cyan", label: "Cyan" },
      { key: "ansi-white", label: "White" },
      { key: "ansi-bright-black", label: "Bright black" },
      { key: "ansi-bright-red", label: "Bright red" },
      { key: "ansi-bright-green", label: "Bright green" },
      { key: "ansi-bright-yellow", label: "Bright yellow" },
      { key: "ansi-bright-blue", label: "Bright blue" },
      { key: "ansi-bright-magenta", label: "Bright magenta" },
      { key: "ansi-bright-cyan", label: "Bright cyan" },
      { key: "ansi-bright-white", label: "Bright white" },
    ],
  },
];

/** The look the app shipped with. tokens.css carries the same values so the first paint needs no script. */
export const GRAPHITE: AppTheme = {
  id: "graphite",
  name: "Graphite",
  dark: true,
  builtin: true,
  colors: {
    bg: "#0e0f11", "surface-1": "#131416", "surface-2": "#1a1c1f", "surface-3": "#23262b", "surface-4": "#2d3137", border: "#25282d", "border-strong": "#363a41",
    text: "#e6e8eb", "text-2": "#b6bbc3", "text-3": "#8d939d",
    accent: "#a8c7fa", "accent-hover": "#c2d9fc", "on-accent": "#062e6f",
    ok: "#81c995", warn: "#fdd663", bad: "#f28b82", "on-bad": "#5c0b06",
    "syn-comment": "#8d939d", "syn-keyword": "#a8c7fa", "syn-string": "#81c995", "syn-number": "#f6db8c", "syn-function": "#cad9f2", "syn-type": "#d6c798", "syn-property": "#d7a19f", "syn-variable": "#b6bbc3",
    "ansi-black": "#23262b", "ansi-red": "#f28b82", "ansi-green": "#81c995", "ansi-yellow": "#fdd663", "ansi-blue": "#a8c7fa", "ansi-magenta": "#cda9be", "ansi-cyan": "#95c8c8", "ansi-white": "#b6bbc3",
    "ansi-bright-black": "#8d939d", "ansi-bright-red": "#eeaca7", "ansi-bright-green": "#a4d4b3", "ansi-bright-yellow": "#f5dc93", "ansi-bright-blue": "#bed3f5", "ansi-bright-magenta": "#d6bfce", "ansi-bright-cyan": "#b1d3d4", "ansi-bright-white": "#e6e8eb",
  },
};

/** Sets the theme's tokens on :root and fires a `themechange` event on `window`. Does not persist anything. */
export function applyTheme(theme: AppTheme): void {
  const root = document.documentElement;
  const set = (name: string, value: string | undefined) => (value === undefined ? root.style.removeProperty(name) : root.style.setProperty(name, value));
  for (const key of COLOR_KEYS) set(`--${key}`, theme.colors[key]);
  root.style.colorScheme = theme.dark ? "dark" : "light";
  root.dataset.scheme = theme.dark ? "dark" : "light";
  set("--font", theme.fonts?.ui);
  set("--mono", theme.fonts?.mono);
  const ui = theme.sizes?.ui;
  set("--fs-md", ui === undefined ? undefined : `${ui}px`);
  set("--fs-sm", ui === undefined ? undefined : `${ui - 0.5}px`);
  set("--fs-xs", ui === undefined ? undefined : `${ui - 1.5}px`);
  set("--fs-lg", theme.sizes?.prose === undefined ? undefined : `${theme.sizes.prose}px`);
  set("--fs-code", theme.sizes?.code === undefined ? undefined : `${theme.sizes.code}px`);
  [6, 8, 12, 16].forEach((r, i) => set(`--r-${i + 1}`, theme.radius === undefined ? undefined : `${r * theme.radius}px`));
  // Native window fill shows on resize gaps and the first frame; the QA harness has no such command.
  getCurrentWindow().setBackgroundColor(theme.colors.bg).catch(() => {});
  window.dispatchEvent(new Event("themechange"));
}

const STORAGE_KEY = "theme";
const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

function isTheme(v: unknown): v is AppTheme {
  if (!v || typeof v !== "object") return false;
  const t = v as Partial<AppTheme>;
  return typeof t.id === "string" && typeof t.name === "string" && typeof t.dark === "boolean" && !!t.colors && COLOR_KEYS.every((k) => isHex(t.colors![k]));
}

/** Applies the saved theme synchronously before the first paint. Called once from main.tsx. */
export function bootTheme(): void {
  let saved: unknown = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    // corrupt value: fall back to Graphite
  }
  themes.active = isTheme(saved) ? saved : GRAPHITE;
  applyTheme(themes.active);
}

/** A custom theme file's content, or null when it is not a theme. Missing colors are derived from its bg, text and accent. */
function fromFile(id: string, text: string): AppTheme | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || !raw.colors || typeof raw.colors !== "object") return null;
  const given: Partial<Record<ColorKey, string>> = {};
  for (const key of COLOR_KEYS) {
    const rgb = parseColor(String((raw.colors as Record<string, unknown>)[key] ?? ""));
    if (rgb) given[key] = toHex(rgb);
  }
  const seed = { bg: given.bg ?? GRAPHITE.colors.bg, text: given.text ?? GRAPHITE.colors.text, accent: given.accent ?? GRAPHITE.colors.accent };
  const colors = { ...deriveColors(seed), ...given };
  const fonts = raw.fonts as AppTheme["fonts"] | undefined;
  const sizes = raw.sizes as AppTheme["sizes"] | undefined;
  return {
    id,
    name: typeof raw.name === "string" && raw.name ? raw.name : id,
    dark: typeof raw.dark === "boolean" ? raw.dark : isDarkScheme(colors.bg, colors.text),
    colors,
    ...(fonts && typeof fonts === "object" ? { fonts } : {}),
    ...(sizes && typeof sizes === "object" ? { sizes } : {}),
    ...(typeof raw.radius === "number" ? { radius: raw.radius } : {}),
  };
}

const themesDir = async () => join(await appConfigDir(), "themes");
const listeners = new Set<() => void>();
let version = 0;
let presets: AppTheme[] = [GRAPHITE];
let loading: Promise<void> | null = null;

// Dynamic: presets.ts imports GRAPHITE from this module, so a static import would read it before it exists.
async function loadPresets() {
  presets = (await import("./themes/presets")).PRESETS;
}

function changed() {
  version++;
  listeners.forEach((l) => l());
}

/** Theme state shared by the gallery and the editor. */
export const themes = {
  /** The saved selection. A preview does not change it. */
  active: GRAPHITE as AppTheme,
  /** Themes the user saved, read from `<appConfigDir>/themes/*.json`. */
  custom: [] as AppTheme[],
  /** Built-in presets followed by custom themes. */
  all(): AppTheme[] {
    return [...presets, ...themes.custom];
  },
  /** Reads custom themes from disk. Safe to call again. */
  async load(): Promise<void> {
    await loadPresets();
    const dir = await themesDir();
    const entries = await listDir(dir).catch(() => []);
    const files = entries.filter((e) => !e.dir && e.name.endsWith(".json"));
    const loaded = await Promise.all(files.map(async (e) => fromFile(e.name.slice(0, -5), await readText(e.path).catch(() => ""))));
    const builtinIds = new Set(presets.map((p) => p.id));
    themes.custom = loaded.filter((t): t is AppTheme => !!t && !builtinIds.has(t.id)).sort((a, b) => a.name.localeCompare(b.name));
    const fresh = themes.all().find((t) => t.id === themes.active.id);
    if (fresh && fresh !== themes.active) {
      themes.active = fresh;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      applyTheme(fresh);
    }
    changed();
  },
  /** Makes a theme the saved selection and applies it. */
  select(id: string): void {
    const theme = themes.all().find((t) => t.id === id);
    if (!theme) return;
    themes.active = theme;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(theme));
    applyTheme(theme);
    changed();
  },
  /** Applies a theme without saving the selection; `null` goes back to the active one. */
  preview(theme: AppTheme | null): void {
    applyTheme(theme ?? themes.active);
  },
  /** Writes a custom theme to disk (rejects for a built-in id) and re-applies it when it is the active one. */
  async save(theme: AppTheme): Promise<void> {
    await loadPresets();
    if (presets.some((p) => p.id === theme.id)) throw new Error(`"${theme.name}" is built in. Duplicate it to make changes.`);
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(theme.id)) throw new Error(`"${theme.id}" is not a valid theme id. Use lowercase letters, digits, - and _.`);
    const saved: AppTheme = { ...theme };
    delete saved.builtin;
    await writeText(await join(await themesDir(), `${theme.id}.json`), JSON.stringify(saved, null, 2) + "\n");
    const i = themes.custom.findIndex((t) => t.id === theme.id);
    themes.custom = i < 0 ? [...themes.custom, saved] : themes.custom.map((t, j) => (j === i ? saved : t));
    if (themes.active.id === theme.id) {
      themes.active = saved;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      applyTheme(saved);
    }
    changed();
  },
  /** Moves a custom theme's file to the Trash; the active selection falls back to Graphite. */
  async remove(id: string): Promise<void> {
    if (!themes.custom.some((t) => t.id === id)) throw new Error(`No custom theme "${id}".`);
    await trashPath(await join(await themesDir(), `${id}.json`));
    themes.custom = themes.custom.filter((t) => t.id !== id);
    if (themes.active.id === id) themes.select(GRAPHITE.id);
    changed();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useThemes(): typeof themes {
  useSyncExternalStore(themes.subscribe, () => version);
  useEffect(() => {
    loading ??= themes.load().catch(() => {
      loading = null;
    });
  }, []);
  return themes;
}
