import {DEFAULT_SCHEME} from "./theme";

export const PREFS_KEY = "ivpterm.prefs.v1";

export interface Prefs {
    fontSize: number;
    fontFamily: string; // id from FONTS, or "custom"
    customFont: string;
    scheme: string;
    fgColor: string; // "" = the scheme's own foreground
    crt: boolean; // glow + scanlines on retro skins
    sidebarVisible: boolean;
    sidebarWidth: number;
}

export const DEFAULT_FONT_SIZE = 13;

export const defaults: Prefs = {
    fontSize: DEFAULT_FONT_SIZE,
    fontFamily: "system",
    customFont: "",
    scheme: DEFAULT_SCHEME,
    fgColor: "",
    crt: true,
    sidebarVisible: true,
    sidebarWidth: 240,
};

export function loadPrefs(): Prefs {
    try {
        return {...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}")};
    } catch {
        return {...defaults};
    }
}

export function savePrefs(p: Prefs): void {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}
