const KEY = "ivpterm.prefs.v1";

export interface Prefs {
    fontSize: number;
    sidebarVisible: boolean;
    sidebarWidth: number;
}

export const DEFAULT_FONT_SIZE = 13;

const defaults: Prefs = {
    fontSize: DEFAULT_FONT_SIZE,
    sidebarVisible: true,
    sidebarWidth: 240,
};

export function loadPrefs(): Prefs {
    try {
        return {...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? "{}")};
    } catch {
        return {...defaults};
    }
}

export function savePrefs(p: Prefs): void {
    localStorage.setItem(KEY, JSON.stringify(p));
}
