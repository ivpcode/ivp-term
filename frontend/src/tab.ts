import {Terminal} from "@xterm/xterm";
import {FitAddon} from "@xterm/addon-fit";
import {SearchAddon} from "@xterm/addon-search";
import {WebLinksAddon} from "@xterm/addon-web-links";
import {Unicode11Addon} from "@xterm/addon-unicode11";
import {WebglAddon} from "@xterm/addon-webgl";
import type {ITheme} from "@xterm/xterm";
import {Browser} from "@wailsio/runtime";

export interface TabLook {
    fontSize: number;
    fontFamily: string;
    theme: ITheme;
}

export interface TabCallbacks {
    onInput(data: string): void;
    onResize(cols: number, rows: number): void;
    onTitle(title: string): void;
    onCwd(cwd: string): void;
    onBell(): void;
}

/** One terminal tab: an xterm.js instance bound to a backend PTY session. */
export class Tab {
    id = "";
    readonly el: HTMLDivElement;
    readonly term: Terminal;
    readonly fit = new FitAddon();
    readonly search = new SearchAddon();
    exited = false;
    activity = false;
    bell = false;

    constructor(container: HTMLElement, look: TabLook, isMac: boolean, cb: TabCallbacks) {
        this.el = document.createElement("div");
        this.el.className = "term";
        container.appendChild(this.el);

        this.term = new Terminal({
            fontFamily: look.fontFamily,
            fontSize: look.fontSize,
            lineHeight: 1.15,
            cursorBlink: true,
            cursorStyle: "bar",
            allowProposedApi: true,
            // Retro skins draw on a transparent canvas so the glow hugs the glyphs.
            allowTransparency: true,
            scrollback: 10_000,
            // Keep Option free for typing @ # [ ] { } on non-US layouts.
            macOptionIsMeta: false,
            macOptionClickForcesSelection: true,
            theme: look.theme,
        });
        this.term.loadAddon(this.fit);
        this.term.loadAddon(this.search);
        this.term.loadAddon(new WebLinksAddon((_e, uri) => void Browser.OpenURL(uri)));
        const unicode = new Unicode11Addon();
        this.term.loadAddon(unicode);
        this.term.unicode.activeVersion = "11";

        this.term.open(this.el);
        try {
            const webgl = new WebglAddon();
            webgl.onContextLoss(() => webgl.dispose());
            this.term.loadAddon(webgl);
        } catch {
            // WebGL unavailable (some WebKitGTK builds): fall back to the DOM renderer.
        }

        // On macOS the menu owns ⌘-shortcuts; never let xterm swallow them.
        this.term.attachCustomKeyEventHandler((e) => !(isMac && e.metaKey));

        this.term.onData((d) => cb.onInput(d));
        this.term.onResize(({cols, rows}) => cb.onResize(cols, rows));
        this.term.onTitleChange((t) => cb.onTitle(t));
        this.term.onBell(() => cb.onBell());
        // OSC 7: file://host/path — emitted by shells with integration enabled.
        this.term.parser.registerOscHandler(7, (data) => {
            try {
                const url = new URL(data);
                if (url.protocol === "file:") cb.onCwd(decodeURIComponent(url.pathname));
            } catch { /* ignore malformed */ }
            return true;
        });
    }

    write(bytes: Uint8Array): void {
        this.term.write(bytes);
    }

    show(): void {
        this.el.classList.add("active");
        this.activity = false;
        this.bell = false;
        this.refit();
        this.term.focus();
    }

    hide(): void {
        this.el.classList.remove("active");
    }

    refit(): void {
        if (!this.el.classList.contains("active")) return;
        try {
            this.fit.fit();
        } catch { /* not attached yet */ }
    }

    setLook(look: TabLook): void {
        this.term.options.fontSize = look.fontSize;
        this.term.options.fontFamily = look.fontFamily;
        this.term.options.theme = look.theme;
        this.refit();
    }

    markExited(): void {
        this.exited = true;
        this.el.classList.add("exited");
        this.term.options.cursorBlink = false;
    }

    dispose(): void {
        this.term.dispose();
        this.el.remove();
    }
}
