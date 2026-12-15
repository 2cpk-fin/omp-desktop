export const isMac = /Mac/.test(navigator.platform);

/** The app keeps every path with `/` separators; Windows hands them over with `\` and accepts `/` back. */
export const slash = /Win/.test(navigator.platform) ? (p: string) => p.replaceAll("\\", "/") : (p: string) => p;

/** The platform's command key is held: Cmd on macOS, Ctrl elsewhere. */
export const mod = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);

/** Prefix for shortcut labels, as in `${MOD}S`. */
export const MOD = isMac ? "⌘" : "Ctrl+";
