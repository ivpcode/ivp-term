import type {ITheme} from "@xterm/xterm";

/** UI chrome colours derived from a scheme, applied as CSS variables. */
export interface UiColors {
    bg: string;
    sidebar: string;
    tabbar: string;
    fg: string;
    fgDim: string;
    fgFaint: string;
    border: string;
    hover: string;
    active: string;
    accent: string;
    panel: string;
}

export interface Scheme {
    id: string;
    name: string;
    dark: boolean;
    /** Retro CRT skins: phosphor colour used for the glow effect. */
    glow?: string;
    term: ITheme;
    ui: UiColors;
}

function scheme(id: string, name: string, dark: boolean, ansi: string[], bg: string, fg: string, accent: string, ui: Partial<UiColors> = {}): Scheme {
    const [black, red, green, yellow, blue, magenta, cyan, white,
        brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = ansi;
    const tint = dark ? "255, 255, 255" : "0, 0, 0";
    return {
        id, name, dark,
        term: {
            background: bg, foreground: fg, cursor: accent, cursorAccent: bg,
            selectionBackground: dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.16)",
            black, red, green, yellow, blue, magenta, cyan, white,
            brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite,
        },
        ui: {
            bg,
            sidebar: ui.sidebar ?? bg,
            tabbar: ui.tabbar ?? bg,
            fg,
            fgDim: ui.fgDim ?? (dark ? "#8a91a0" : "#5f6670"),
            fgFaint: ui.fgFaint ?? (dark ? "#5a606c" : "#9aa0a8"),
            border: `rgba(${tint}, ${dark ? 0.08 : 0.1})`,
            hover: `rgba(${tint}, ${dark ? 0.06 : 0.05})`,
            active: ui.active ?? `rgba(${tint}, ${dark ? 0.1 : 0.08})`,
            accent,
            panel: ui.panel ?? (dark ? "#1b1f29" : "#ffffff"),
        },
    };
}

// ---- retro monochrome monitors -------------------------------------------

function hex(c: string): [number, number, number] {
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: string, b: string, t: number): string {
    const [ar, ag, ab] = hex(a);
    const [br, bg, bb] = hex(b);
    const m = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
    return `#${m(ar, br)}${m(ag, bg)}${m(ab, bb)}`;
}

/**
 * A single-colour CRT: every ANSI colour becomes a brightness level of the
 * phosphor, the way programs looked on a monochrome monitor.
 */
function phosphor(id: string, name: string, bg: string, fg: string, bright: string, chrome: string): Scheme {
    const lv = (t: number) => mix(bg, fg, t);
    const ansi = [
        lv(0.22), lv(0.72), lv(0.86), lv(0.92), lv(0.6), lv(0.68), lv(0.8), fg,
        lv(0.48), mix(fg, bright, 0.5), bright, bright, lv(0.78), mix(fg, bright, 0.4), bright, bright,
    ];
    const s = scheme(id, name, true, ansi, bg, fg, fg, {
        sidebar: chrome, tabbar: mix(chrome, bg, 0.5), fgDim: lv(0.62), fgFaint: lv(0.4),
        active: `${fg}26`, panel: mix(chrome, fg, 0.06),
    });
    s.ui.fg = mix(bg, fg, 0.9);
    s.term.selectionBackground = `${fg}55`;
    s.glow = fg;
    return s;
}

export const RETRO: Scheme[] = [
    phosphor("green-phosphor", "Green Phosphor", "#050b06", "#33ff66", "#b8ffc8", "#08130a"),
    phosphor("amber-phosphor", "Amber Phosphor", "#0d0800", "#ffb000", "#ffe0a0", "#160e02"),
    phosphor("white-phosphor", "White Phosphor", "#0a0b0d", "#e6edf2", "#ffffff", "#121418"),
    phosphor("slate-terminal", "Slate Terminal", "#2a2c2f", "#d9d9d6", "#ffffff", "#232528"),
    phosphor("ice-phosphor", "Ice Phosphor", "#03080d", "#7fd8ff", "#d4f2ff", "#07111a"),
    scheme("dos-blue", "DOS Blue", true,
        ["#000000", "#aa0000", "#00aa00", "#aa5500", "#0000aa", "#aa00aa", "#00aaaa", "#aaaaaa",
            "#555555", "#ff5555", "#55ff55", "#ffff55", "#5555ff", "#ff55ff", "#55ffff", "#ffffff"],
        "#0000aa", "#c8c8c8", "#ffff55",
        {sidebar: "#000080", tabbar: "#00008c", fgDim: "#aaaaee", fgFaint: "#7777cc", panel: "#000a8c", active: "rgba(255,255,85,0.16)"}),
];

export const SCHEMES: Scheme[] = [
    scheme("midnight", "Midnight", true,
        ["#1c1f27", "#ff6b7a", "#7ee2a8", "#ffcb6b", "#7aa2ff", "#c792ea", "#78dce8", "#d7dae0",
            "#4b515d", "#ff8b97", "#9ff0bf", "#ffdb8f", "#9dbbff", "#dab0f5", "#9de8f0", "#ffffff"],
        "#0e1016", "#d7dae0", "#7aa2ff",
        {sidebar: "#151820", tabbar: "#12141b", active: "rgba(122, 162, 255, 0.14)"}),
    scheme("solarized-dark", "Solarized Dark", true,
        ["#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5",
            "#586e75", "#cb4b16", "#93a1a1", "#839496", "#6c9fd2", "#6c71c4", "#3fb8af", "#fdf6e3"],
        "#002b36", "#93a1a1", "#2aa198",
        {sidebar: "#04313d", tabbar: "#002f3b", fgDim: "#839496", panel: "#073642"}),
    scheme("solarized-light", "Solarized Light", false,
        ["#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5",
            "#586e75", "#cb4b16", "#93a1a1", "#839496", "#6c9fd2", "#6c71c4", "#3fb8af", "#fdf6e3"],
        "#fdf6e3", "#586e75", "#268bd2",
        {sidebar: "#f3ecd8", tabbar: "#f7f0dc", fgDim: "#657b83", panel: "#fffbef"}),
    scheme("gruvbox", "Gruvbox Dark", true,
        ["#282828", "#cc241d", "#98971a", "#d79921", "#458588", "#b16286", "#689d6a", "#a89984",
            "#928374", "#fb4934", "#b8bb26", "#fabd2f", "#83a598", "#d3869b", "#8ec07c", "#ebdbb2"],
        "#282828", "#ebdbb2", "#fabd2f",
        {sidebar: "#1f1f1f", tabbar: "#242424", fgDim: "#a89984", panel: "#32302f"}),
    scheme("nord", "Nord", true,
        ["#3b4252", "#bf616a", "#a3be8c", "#ebcb8b", "#81a1c1", "#b48ead", "#88c0d0", "#e5e9f0",
            "#4c566a", "#bf616a", "#a3be8c", "#ebcb8b", "#81a1c1", "#b48ead", "#8fbcbb", "#eceff4"],
        "#2e3440", "#d8dee9", "#88c0d0",
        {sidebar: "#272c36", tabbar: "#2a303b", fgDim: "#9aa3b5", panel: "#3b4252"}),
    scheme("paper", "Paper", false,
        ["#24292f", "#cf222e", "#116329", "#7d4e00", "#0969da", "#8250df", "#1b7c83", "#6e7781",
            "#57606a", "#a40e26", "#1a7f37", "#953800", "#218bff", "#a475f9", "#3192aa", "#8c959f"],
        "#ffffff", "#24292f", "#0969da",
        {sidebar: "#f6f8fa", tabbar: "#f6f8fa", panel: "#ffffff"}),
];

export const DEFAULT_SCHEME = "midnight";

export const ALL_SCHEMES: Scheme[] = [...SCHEMES, ...RETRO];

export function getScheme(id: string): Scheme {
    return ALL_SCHEMES.find((s) => s.id === id) ?? SCHEMES[0];
}

/** Quick picks for the font colour, besides the free colour picker. */
export const FG_PRESETS = ["#33ff66", "#ffb000", "#e6edf2", "#7fd8ff", "#ff6bb5", "#d7dae0", "#24292f"];

/** Applies a scheme's chrome colours to the document. */
export function applyUi(s: Scheme, crt = true): void {
    const root = document.documentElement.style;
    const u = s.ui;
    root.setProperty("--bg", u.bg);
    root.setProperty("--bg-sidebar", u.sidebar);
    root.setProperty("--bg-tabbar", u.tabbar);
    root.setProperty("--fg", u.fg);
    root.setProperty("--fg-dim", u.fgDim);
    root.setProperty("--fg-faint", u.fgFaint);
    root.setProperty("--border", u.border);
    root.setProperty("--bg-hover", u.hover);
    root.setProperty("--bg-active", u.active);
    root.setProperty("--accent", u.accent);
    root.setProperty("--panel", u.panel);
    document.documentElement.classList.toggle("light", !s.dark);
    document.documentElement.classList.toggle("crt", crt && !!s.glow);
    root.setProperty("--glow", s.glow ?? "transparent");
    root.setProperty("--glow-soft", s.glow ? `${s.glow}66` : "transparent");
    // Native controls (select, scrollbars) follow the scheme too.
    document.documentElement.style.colorScheme = s.dark ? "dark" : "light";
}

/** Terminal fonts offered in Settings. "custom" lets the user type any installed font. */
export const FONTS: {id: string; label: string; css: string}[] = [
    {id: "system", label: "System monospace", css: "ui-monospace"},
    {id: "vt323", label: "VT323 (80s terminal, bundled)", css: '"VT323"'},
    {id: "sf-mono", label: "SF Mono", css: '"SF Mono"'},
    {id: "menlo", label: "Menlo", css: "Menlo"},
    {id: "monaco", label: "Monaco", css: "Monaco"},
    {id: "jetbrains", label: "JetBrains Mono", css: '"JetBrains Mono"'},
    {id: "fira", label: "Fira Code", css: '"Fira Code"'},
    {id: "cascadia", label: "Cascadia Code", css: '"Cascadia Code"'},
    {id: "consolas", label: "Consolas", css: "Consolas"},
    {id: "dejavu", label: "DejaVu Sans Mono", css: '"DejaVu Sans Mono"'},
    {id: "courier", label: "Courier New", css: '"Courier New"'},
];

const FALLBACK = 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

export function fontStack(id: string, custom: string): string {
    if (id === "custom" && custom.trim()) return `"${custom.trim().replace(/"/g, "")}", ${FALLBACK}`;
    const f = FONTS.find((x) => x.id === id);
    return f ? `${f.css}, ${FALLBACK}` : FALLBACK;
}
