import {DEFAULT_SCHEME} from "./theme";

export const PREFS_KEY = "ivpterm.prefs.v1";

export interface Prefs {
    fontSize: number;
    fontFamily: string; // id from FONTS, or "custom"
    customFont: string;
    scheme: string;
    fgColor: string; // "" = the scheme's own foreground
    crt: boolean; // phosphor glow + scanlines on the terminal text
    mono: boolean; // tint every ANSI colour with the font colour
    sidebarVisible: boolean;
    sidebarWidth: number;
    hideTitleBar: boolean; // Linux: no system title bar; the strips drag the window and carry its buttons
}

export const DEFAULT_FONT_SIZE = 13;

export const defaults: Prefs = {
    fontSize: DEFAULT_FONT_SIZE,
    fontFamily: "system",
    customFont: "",
    scheme: DEFAULT_SCHEME,
    fgColor: "",
    crt: false,
    mono: false,
    sidebarVisible: true,
    sidebarWidth: 240,
    hideTitleBar: false,
};

// v0.1.2 had whole-window retro skins; they are now font-colour presets.
const RETIRED_SKINS: Record<string, string> = {
    "green-phosphor": "#33ff66", "amber-phosphor": "#ffb000", "white-phosphor": "#e6edf2",
    "ice-phosphor": "#7fd8ff", "slate-terminal": "#d9d9d6", "dos-blue": "",
};

export function loadPrefs(): Prefs {
    let p: Prefs;
    try {
        p = {...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}")};
    } catch {
        p = {...defaults};
    }
    if (p.scheme in RETIRED_SKINS) {
        p.fgColor = p.fgColor || RETIRED_SKINS[p.scheme];
        p.scheme = defaults.scheme;
    }
    return p;
}

export function savePrefs(p: Prefs): void {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}
