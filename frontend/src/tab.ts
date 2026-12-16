import {Terminal} from "@xterm/xterm";
import {FitAddon} from "@xterm/addon-fit";
import {SearchAddon} from "@xterm/addon-search";
import {WebLinksAddon} from "@xterm/addon-web-links";
import {Unicode11Addon} from "@xterm/addon-unicode11";
import {WebglAddon} from "@xterm/addon-webgl";
import type {ITheme} from "@xterm/xterm";
import {Browser} from "@wailsio/runtime";
import {fixDirectInput} from "./directinput";

export interface TabLook {
    fontSize: number;
    fontFamily: string;
    theme: ITheme;
}

export interface TabCallbacks {
    onInput(data: string): void;
    onResize(cols: number, rows: number): void;
    onTitle(title: string): void;
    onCwd(cwd: string, host: string): void;
    onBell(): void;
    onFocus(): void;
    /** `ivpt a` running in this terminal (here or over ssh) attached, detached or ended. */
    onIvpt(event: string, session: string, path: string): void;
}

/** One terminal pane: an xterm.js instance bound to a backend PTY session. A tab holds one or more. */
export class Tab {
    id = "";
    readonly el: HTMLDivElement;
    readonly term: Terminal;
    private readonly unfixInput: () => void;
    readonly fit = new FitAddon();
    readonly search = new SearchAddon();
    exited = false;
    /** Per-session overrides of the Settings colours; "" means "use the default". */
    colors = {fg: "", bg: ""};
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
        // Accented letters on WebKitGTK/Linux: xterm sends them twice, with DELs (see directinput.ts).
        this.unfixInput = fixDirectInput(this.term, this.el);
        void this.reloadFont(look);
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
        this.term.textarea?.addEventListener("focus", () => cb.onFocus());
        // OSC 7: file://host/path — emitted by shells with integration enabled.
        // ESC ] 7717 ; ivpt ; <event> ; <session> ; <path> BEL, from `ivpt a`.
        this.term.parser.registerOscHandler(7717, (data) => {
            const [tag, event, session, path] = data.split(";");
            if (tag === "ivpt" && event) {
                try {
                    cb.onIvpt(event, decodeURIComponent(session ?? ""), decodeURIComponent(path ?? ""));
                } catch { /* ignore malformed */ }
            }
            return true;
        });
        this.term.parser.registerOscHandler(7, (data) => {
            try {
                const url = new URL(data);
                if (url.protocol === "file:") cb.onCwd(decodeURIComponent(url.pathname), url.hostname);
            } catch { /* ignore malformed */ }
            return true;
        });
    }

    write(bytes: Uint8Array): void {
        this.term.write(bytes);
    }

    /** Makes this the pane that receives input. */
    focus(): void {
        this.activity = false;
        this.bell = false;
        this.refit();
        this.term.focus();
    }

    refit(): void {
        // Hidden tabs keep their size (visibility, not display), so fitting is safe.
        if (!this.el.isConnected || this.el.clientWidth === 0) return;
        try {
            this.fit.fit();
        } catch { /* not attached yet */ }
    }

    setLook(look: TabLook): void {
        this.term.options.fontSize = look.fontSize;
        this.term.options.fontFamily = look.fontFamily;
        this.term.options.theme = look.theme;
        this.refit();
        void this.reloadFont(look);
    }

    // A web font that finishes loading after xterm measured the cell leaves glyphs
    // rasterised with the wrong metrics. Wait for it, then re-measure and redraw.
    private async reloadFont(look: TabLook): Promise<void> {
        try {
            await document.fonts.load(`${look.fontSize}px ${look.fontFamily}`);
            await document.fonts.ready;
        } catch { /* ignore */ }
        if (this.term.options.fontFamily !== look.fontFamily) return;
        // Re-setting the family forces xterm to measure the cell again.
        this.term.options.fontFamily = look.fontFamily + " ";
        this.term.options.fontFamily = look.fontFamily;
        this.term.refresh(0, this.term.rows - 1);
        this.refit();
    }

    markExited(): void {
        this.exited = true;
        this.el.classList.add("exited");
        this.term.options.cursorBlink = false;
    }

    dispose(): void {
        this.unfixInput();
        this.term.dispose();
        this.el.remove();
    }
}
