import "@xterm/xterm/css/xterm.css";
import "@fontsource/vt323";
import "./style.css";
import {Clipboard, Events as WailsEvents, System, Window} from "@wailsio/runtime";
import {TerminalService as API} from "../bindings/github.com/ivpcode/ivp-term";
import {Tab} from "./tab";
import {closeMenu, showMenu, type MenuItem} from "./contextmenu";
import {setupReconnect} from "./reconnect";
import {DEFAULT_FONT_SIZE, PREFS_KEY, defaults, loadPrefs, savePrefs} from "./prefs";
import {FONTS, PHOSPHORS, SCHEMES, SESSION_BG, SESSION_FG, applyUi, fontStack, getScheme, luminance, monochrome, type Scheme} from "./theme";
import type {TabLook} from "./tab";
import {Events, type DataEvent, type ExitEvent, type SessionInfo, type TargetEvent} from "./types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const appEl = $("app");
const terminalsEl = $("terminals");
// Moved into the strips of the top-left and top-right sections.
const sidebarToggle = $("sidebar-toggle");
const settingsOpen = $("settings-open");
const winControls = $("win-controls");
const listLocal = $<HTMLUListElement>("list-local");
const listRemote = $<HTMLUListElement>("list-remote");
const groupRemote = $("group-remote");
const listBg = $<HTMLUListElement>("list-bg");
const groupBg = $("group-bg");
const findbar = $("findbar");
const findInput = $<HTMLInputElement>("find-input");

// The Wails runtime fills in its environment asynchronously, so System.IsMac()
// can still be false while this module initialises: trust the user agent too.
const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent) || System.IsMac();
// System.IsLinux() reads an environment Wails may not have loaded yet: the user agent is there at once.
const isLinux = !isMac && (/Linux|X11/.test(navigator.userAgent) || System.IsLinux());
let prefs = loadPrefs();
const decoder = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

let windowName = "";
let home = "";
let renaming: string | null = null;
let renameIn: "tab" | "sidebar" = "tab";
let sessions: SessionInfo[] = [];

// PTY output can arrive before Create() resolves with the new id: park it.
let creating = 0;
const early = new Map<string, Uint8Array[]>();

// ---------------------------------------------------------------- sections and tabs

/**
 * The terminal area is a tree of sections, as in Brainy-Dev and VS Code. A section
 * is a leaf with its own tab strip and shows one of its terminals (tabs); a split
 * puts two parts side by side ("v") or one above the other ("h"). Splitting moves a
 * tab into a new section next to its own; merging gives a section's tabs back to its
 * neighbour. No shell is ever started or ended by any of it.
 */
interface Section {
    kind: "section";
    el: HTMLDivElement;
    strip: HTMLDivElement;
    body: HTMLDivElement;
    tabs: Tab[];
    active: Tab | null;
}
interface Split {
    kind: "split";
    dir: "v" | "h";
    /** Share of `a`, 0.15–0.85. */
    ratio: number;
    a: Node;
    b: Node;
}
type Node = Section | Split;

const MAX_SECTIONS = 4;
// Types the ssh command again when a connection to an `ivpt a` session drops.
const reconnect = setupReconnect((pane, data) => pane.id && void API.Write(pane.id, data));
let dragging: Tab | null = null; // a tab being dragged to another strip

let current: Section = newSection(); // the section with the focus
let root: Node = current;
let active: Tab | null = null; // its terminal
let maximized: Section | null = null;
const shown = (): Node => maximized ?? root;
// Panes that just changed size: the shell redraws its prompt, which is not "activity".
const quietUntil = new WeakMap<Tab, number>();

function newSection(): Section {
    const el = document.createElement("div");
    el.className = "section";
    const strip = document.createElement("div");
    strip.className = "strip";
    strip.setAttribute("role", "tablist");
    const body = document.createElement("div");
    body.className = "section-body";
    el.append(strip, body);
    const sec: Section = {kind: "section", el, strip, body, tabs: [], active: null};
    // A click anywhere in the section makes it the current one.
    body.addEventListener("mousedown", () => sec.active && current !== sec && show(sec.active, false), true);
    strip.ondragover = (e) => {
        if (!dragging) return;
        e.preventDefault();
        strip.classList.add("drop");
    };
    strip.ondragleave = () => strip.classList.remove("drop");
    strip.ondrop = (e) => {
        e.preventDefault();
        strip.classList.remove("drop");
        const target = (e.target as Element).closest<HTMLElement>(".tab");
        const before = target ? allPanes().find((p) => p.id === target.dataset.id) ?? null : null;
        if (dragging) moveTab(dragging, sec, before);
        dragging = null;
    };
    strip.ondblclick = (e) => {
        if (e.target === strip || (e.target as Element).classList.contains("strip-fill")) void newTab("", undefined, sec);
    };
    return sec;
}

const sectionsOf = (n: Node): Section[] => (n.kind === "section" ? [n] : [...sectionsOf(n.a), ...sectionsOf(n.b)]);
const sections = () => sectionsOf(root);
const allPanes = () => sections().flatMap((s) => s.tabs);
const findPane = (id: string) => allPanes().find((p) => p.id === id);
const sectionOf = (p: Tab) => sections().find((s) => s.tabs.includes(p));

function replaceNode(n: Node, target: Node, by: Node): Node {
    if (n === target) return by;
    if (n.kind === "split") {
        n.a = replaceNode(n.a, target, by);
        n.b = replaceNode(n.b, target, by);
    }
    return n;
}

function parentOf(n: Node, target: Node): Split | null {
    if (n.kind === "section") return null;
    if (n.a === target || n.b === target) return n;
    return parentOf(n.a, target) ?? parentOf(n.b, target);
}

/** Takes an empty section out of the tree; its neighbour fills the room. Returns the section to focus. */
function removeSection(sec: Section): Section | null {
    const parent = parentOf(root, sec);
    if (!parent) return null;
    const sibling = parent.a === sec ? parent.b : parent.a;
    root = replaceNode(root, parent, sibling);
    sec.el.remove();
    if (maximized === sec) maximized = null;
    return sectionsOf(sibling)[0];
}

/** Opens a terminal as a new tab of a section (the current one by default). */
async function newTab(cwd = "", existing?: SessionInfo, sec: Section = current): Promise<void> {
    await addPane(sec, cwd, existing);
}

/** Why `pane` cannot be split off its section, or undefined if it can. */
function splitBlocked(pane: Tab | null | undefined): string | undefined {
    const sec = pane && sectionOf(pane);
    if (!pane || !sec) return "No terminal";
    if (sec.tabs.length < 2) return "It is the only tab of its section: splitting needs another tab to stay here";
    if (sections().length >= MAX_SECTIONS) return `At most ${MAX_SECTIONS} sections`;
    return undefined;
}

/**
 * Moves a tab out of its section into a new one, half and half: to the right ("v") or
 * below ("h"), or to the left / above with `before`. Each section keeps its own tabs.
 */
function split(pane: Tab | null | undefined, dir: "v" | "h", before = false): void {
    if (!pane || splitBlocked(pane)) return;
    const sec = sectionOf(pane)!;
    const i = sec.tabs.indexOf(pane);
    sec.tabs.splice(i, 1);
    if (sec.active === pane) sec.active = sec.tabs[i] ?? sec.tabs[i - 1] ?? null;
    const ns = newSection();
    ns.tabs = [pane];
    ns.active = pane;
    ns.body.appendChild(pane.el);
    const node: Split = {kind: "split", dir, ratio: 0.5, a: before ? ns : sec, b: before ? sec : ns};
    root = replaceNode(root, sec, node);
    maximized = null;
    layout();
    focusPane(pane);
}

/** Gives a section's tabs to its neighbour (the first section of the other half) and removes it. */
function merge(sec: Section): void {
    const parent = parentOf(root, sec);
    if (!parent) return;
    const dest = sectionsOf(parent.a === sec ? parent.b : parent.a)[0];
    const keep = sec.active;
    for (const t of sec.tabs) dest.body.appendChild(t.el);
    dest.tabs.push(...sec.tabs);
    sec.tabs = [];
    removeSection(sec);
    if (keep) dest.active = keep;
    layout();
    if (dest.active) focusPane(dest.active);
}

/** Moves a tab to another section (or to another place in its own), before `before`. */
function moveTab(pane: Tab, dest: Section, before: Tab | null): void {
    const from = sectionOf(pane);
    if (!from || pane === before) return;
    const i = from.tabs.indexOf(pane);
    from.tabs.splice(i, 1);
    if (from.active === pane) from.active = from.tabs[i] ?? from.tabs[i - 1] ?? null;
    const at = before ? dest.tabs.indexOf(before) : -1;
    dest.tabs.splice(at < 0 ? dest.tabs.length : at, 0, pane);
    dest.body.appendChild(pane.el);
    dest.active = pane;
    if (from !== dest && from.tabs.length === 0) removeSection(from);
    layout();
    focusPane(pane);
}

/** Every tab back into a single section, in order (Expand / Restore). */
function mergeAll(): void {
    const all = sections();
    if (all.length < 2) return;
    const [first, ...rest] = all;
    for (const s of rest) {
        for (const t of s.tabs) first.body.appendChild(t.el);
        first.tabs.push(...s.tabs);
        s.tabs = [];
        s.el.remove();
    }
    root = first;
    maximized = null;
    layout();
    const keep = active && first.tabs.includes(active) ? active : first.active ?? first.tabs[0];
    if (keep) focusPane(keep);
}

/** Every section the same size. */
function equalize(): void {
    const walk = (n: Node): number => {
        if (n.kind === "section") return 1;
        const a = walk(n.a);
        const b = walk(n.b);
        n.ratio = a / (a + b);
        return a + b;
    };
    walk(root);
    layout();
}

function toggleMaximize(sec: Section): void {
    maximized = maximized === sec ? null : sec;
    layout();
    if (sec.active) focusPane(sec.active);
}

async function addPane(sec: Section, cwd: string, existing?: SessionInfo): Promise<void> {
    const pane: Tab = new Tab(sec.body, look(), isMac, {
        onInput: (d) => {
            if (pane.exited) return closePane(pane, "gone");
            reconnect.typed(pane);
            if (pane.id) void API.Write(pane.id, d);
        },
        onResize: (c, r) => pane.id && void API.Resize(pane.id, c, r),
        onTitle: (t) => pane.id && void API.SetTitle(pane.id, t),
        onCwd: (p) => {
            if (!pane.id) return;
            const s = info(pane.id);
            // Inside ssh the path is the remote one: keep it apart from the local cwd.
            if (s?.remote) {
                remoteDirs.set(pane.id, {remote: s.remote, dir: p});
                render();
            } else void API.SetCwd(pane.id, p);
        },
        onBell: () => {
            if (pane !== active) {
                pane.bell = true;
                render();
            }
        },
        onIvpt: (event, session, path) => reconnect.ivpt(pane, event, session, path),
        onFocus: () => {
            // Look the section up: splits and merges move tabs between sections.
            if (active !== pane) show(pane, false);
        },
    });
    onMenu(pane.el, (x, y) => {
        focusPane(pane);
        paneMenu(pane, x, y);
    });
    // Next to the section's active tab.
    const at = sec.active ? sec.tabs.indexOf(sec.active) + 1 : sec.tabs.length;
    sec.tabs.splice(at, 0, pane);
    show(pane);

    // A session being attached replays its screen: that is not "activity".
    quietUntil.set(pane, Date.now() + 3000);
    creating++;
    try {
        const s = existing
            ? await API.Attach(windowName, existing.id, pane.term.cols, pane.term.rows)
            : await API.Create(windowName, cwd, pane.term.cols, pane.term.rows);
        pane.id = s.id;
        if (s.colors && (s.colors.fg || s.colors.bg)) {
            pane.colors = {fg: s.colors.fg, bg: s.colors.bg};
            applyPaneLook(pane);
        }
        for (const chunk of early.get(pane.id) ?? []) pane.write(chunk);
    } catch (err) {
        pane.term.write(`\x1b[31mivpterm: could not start shell: ${err}\x1b[0m\r\n`);
        pane.markExited();
    } finally {
        early.clear();
        creating--;
    }
    render();
}

// ---------------------------------------------------------------- saved arrangement

/** The arrangement as session ids, kept so that reopening the app shows it again. */
type Saved = {tabs: string[]; active?: string} | {dir: "v" | "h"; ratio: number; a: Saved; b: Saved};
const LAYOUT_KEY = "ivpterm.layout.v1";
let restoring = true; // until boot has put the saved arrangement back

function save(n: Node): Saved {
    if (n.kind === "section") return {tabs: n.tabs.map((t) => t.id).filter(Boolean), active: n.active?.id};
    return {dir: n.dir, ratio: n.ratio, a: save(n.a), b: save(n.b)};
}

function saveLayout(): void {
    if (restoring || allPanes().some((p) => !p.id)) return;
    try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(save(root)));
    } catch {
        /* storage full or unavailable: the arrangement is only a convenience */
    }
}

/**
 * Puts the tabs of the first section back where they were when the app was last
 * closed. Sessions that are gone leave their sections out; new ones stay in the first.
 */
function restoreLayout(): void {
    let saved: Saved;
    try {
        saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null");
    } catch {
        return;
    }
    if (!saved || root.kind !== "section") return;
    const pool = root;
    const take = (id: string) => pool.tabs.find((t) => t.id === id);
    const used = new Set<Tab>();
    const rebuild = (n: Saved): Node | null => {
        if ("tabs" in n) {
            const tabs = n.tabs.map(take).filter((t): t is Tab => !!t && !used.has(t));
            if (tabs.length === 0) return null;
            tabs.forEach((t) => used.add(t));
            const sec = newSection();
            sec.tabs = tabs;
            sec.active = tabs.find((t) => t.id === n.active) ?? tabs[0];
            return sec;
        }
        const a = rebuild(n.a);
        const b = rebuild(n.b);
        if (!a || !b) return a ?? b;
        return {kind: "split", dir: n.dir, ratio: Math.max(0.15, Math.min(0.85, n.ratio)), a, b};
    };
    const built = rebuild(saved);
    if (!built || built.kind === "section") return; // nothing to arrange
    const first = sectionsOf(built)[0];
    first.tabs.push(...pool.tabs.filter((t) => !used.has(t)));
    for (const sec of sectionsOf(built)) for (const t of sec.tabs) sec.body.appendChild(t.el);
    pool.el.remove();
    root = built;
    current = first;
    if (sectionsOf(root).length > MAX_SECTIONS) return mergeAll();
    layout();
    show(current.active);
}

/** Builds the section tree in the page, with draggable dividers between the parts. */
function layout(): void {
    // A maximized section is shown alone; the others wait outside the page.
    terminalsEl.replaceChildren(build(shown(), 1));
    terminalsEl.classList.toggle("multi", shown().kind === "split");
    const until = Date.now() + 1500;
    allPanes().forEach((p) => quietUntil.set(p, until));
    refresh();
    // Moving a canvas in the page clears it: draw every visible terminal again.
    requestAnimationFrame(() =>
        sectionsOf(shown()).forEach((s) => {
            s.active?.refit();
            s.active?.term.refresh(0, s.active.term.rows - 1);
        }),
    );
}

function build(n: Node, weight: number): HTMLElement {
    if (n.kind === "section") {
        n.el.style.flex = `${weight} 1 0`;
        return n.el;
    }
    const el = document.createElement("div");
    el.className = `split ${n.dir}`;
    el.style.flex = `${weight} 1 0`;
    const a = build(n.a, n.ratio);
    const b = build(n.b, 1 - n.ratio);
    el.append(a, divider(n, a, b), b);
    return el;
}

function divider(node: Split, a: HTMLElement, b: HTMLElement): HTMLElement {
    const d = document.createElement("div");
    d.className = "divider";
    d.title = "Drag to resize · double-click to make them equal";
    d.ondblclick = () => {
        node.ratio = 0.5;
        layout();
    };
    d.onmousedown = (e) => {
        e.preventDefault();
        const horizontal = node.dir === "h";
        const size = (el: HTMLElement) => (horizontal ? el.offsetHeight : el.offsetWidth);
        const start = horizontal ? e.clientY : e.clientX;
        const sa = size(a);
        const sb = size(b);
        const refit = () => [...sectionsOf(node.a), ...sectionsOf(node.b)].forEach((s) => s.active?.refit());
        d.classList.add("dragging");
        document.body.classList.add(horizontal ? "resizing-h" : "resizing-v");
        const move = (ev: MouseEvent) => {
            const delta = (horizontal ? ev.clientY : ev.clientX) - start;
            const na = Math.max(80, Math.min(sa + sb - 80, sa + delta));
            node.ratio = Math.max(0.15, Math.min(0.85, na / (sa + sb)));
            a.style.flex = `${node.ratio} 1 0`;
            b.style.flex = `${1 - node.ratio} 1 0`;
            refit();
        };
        const up = () => {
            d.classList.remove("dragging");
            document.body.classList.remove("resizing-h", "resizing-v");
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            active?.term.focus();
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
    };
    return d;
}

/** Shows each section's active terminal and marks the current section. */
function refresh(): void {
    for (const s of sections()) {
        s.el.classList.toggle("current", s === current);
        for (const t of s.tabs) t.el.classList.toggle("shown", t === s.active);
    }
}

/** Selects a terminal: the active tab of its section, and the focused one. */
function show(pane: Tab | null | undefined, focus = true): void {
    const sec = pane && sectionOf(pane);
    if (!pane || !sec) return;
    sec.active = pane;
    current = sec;
    active = pane;
    pane.activity = pane.bell = false;
    if (maximized && maximized !== sec) {
        maximized = null;
        layout();
    } else refresh();
    requestAnimationFrame(() => {
        pane.refit();
        pane.term.refresh(0, pane.term.rows - 1);
    });
    if (focus) pane.focus();
    render();
}

function focusPane(pane: Tab | null | undefined): void {
    if (!pane) return;
    show(pane);
    // A native menu hands focus back to the old pane when it closes: take it again.
    setTimeout(() => active === pane && pane.term.focus(), 80);
}

/**
 * Removes a terminal. "kill" ends its session (Close), "detach" leaves it running in
 * the background, "gone" is for a session that already ended. A section left empty
 * closes; the window closes with its last terminal.
 */
function closePane(pane: Tab | null | undefined, how: "kill" | "detach" | "gone" = "kill"): void {
    const sec = pane && sectionOf(pane);
    if (!pane || !sec) return;
    if (pane.id && how === "kill") void API.Close(pane.id);
    if (pane.id && how === "detach") void API.Detach(pane.id);
    const i = sec.tabs.indexOf(pane);
    sec.tabs.splice(i, 1);
    reconnect.forget(pane);
    pane.dispose();
    if (sec.active === pane) sec.active = sec.tabs[i] ?? sec.tabs[i - 1] ?? null;
    if (allPanes().length === 0) {
        active = null;
        void Window.Close();
        return;
    }
    let next = sec;
    if (sec.tabs.length === 0) {
        next = removeSection(sec) ?? sections()[0];
        layout();
    }
    if (current === sec || active === pane) show(next.active ?? next.tabs[0]);
    else render();
}

function closeOthers(pane: Tab): void {
    const sec = sectionOf(pane);
    if (!sec) return;
    for (const t of [...sec.tabs]) if (t !== pane) closePane(t);
    show(pane);
}

/** Next/previous tab of the current section. */
function cycle(delta: number): void {
    const n = current.tabs.length;
    if (n < 2 || !current.active) return;
    show(current.tabs[(current.tabs.indexOf(current.active) + delta + n) % n]);
}

/** Next/previous section. */
function cyclePane(delta: number): void {
    const all = sections();
    if (all.length < 2) return;
    const s = all[(all.indexOf(current) + delta + all.length) % all.length];
    show(s.active ?? s.tabs[0]);
}

// ---------------------------------------------------------------- context menus

/**
 * Opens a menu on right-click and, on macOS, on Ctrl+click: the mouse-down opens it
 * and a contextmenu that may follow is ignored. (At the top of the window those
 * clicks reach the page only thanks to titlebar_click_darwin.go.)
 */
let menuOpenedAt = 0;
function onMenu(el: HTMLElement, open: (x: number, y: number) => void): void {
    el.addEventListener("mousedown", (e) => {
        if (!isMac || !e.ctrlKey || e.button !== 0) return;
        e.preventDefault(); // no text selection, no tab drag, no window drag
        e.stopPropagation();
        menuOpenedAt = Date.now();
        // The click that follows on release is part of the Ctrl+click: swallow it.
        el.addEventListener("click", (c) => {
            c.stopPropagation();
            c.preventDefault();
        }, {capture: true, once: true});
        open(e.clientX, e.clientY);
    }, true);
    el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - menuOpenedAt < 500) return;
        open(e.clientX, e.clientY);
    });
}

const KEYS = isMac
    ? {expand: "⇧⌘X", splitV: "⌘D", splitH: "⇧⌘D", newTab: "⌘T", dup: "⇧⌘T", rename: "⌘R", closePane: "⌘W",
        copy: "⌘C", paste: "⌘V", all: "⌘A", clear: "⌘K", find: "⌘F"}
    : {expand: "Ctrl+Shift+X", splitV: "Ctrl+Shift+E", splitH: "Ctrl+Shift+O", newTab: "Ctrl+Shift+T", dup: "Ctrl+Shift+D", rename: "Ctrl+Shift+R",
        closePane: "Ctrl+Shift+W", copy: "Ctrl+Shift+C", paste: "Ctrl+Shift+V",
        all: "Ctrl+Shift+A", clear: "Ctrl+Shift+K", find: "Ctrl+Shift+F"};

/** Split and merge items for a terminal. */
function splitItems(pane: Tab, all = true): MenuItem[] {
    const sec = sectionOf(pane)!;
    const blocked = splitBlocked(pane);
    const keys = pane === active;
    const items: MenuItem[] = [
        {label: "Split Vertically", shortcut: keys ? KEYS.splitV : undefined, disabled: !!blocked, hint: blocked ?? "This tab in a new section on the right", run: () => split(pane, "v")},
        {label: "Split Horizontally", shortcut: keys ? KEYS.splitH : undefined, disabled: !!blocked, hint: blocked ?? "This tab in a new section below", run: () => split(pane, "h")},
    ];
    if (all) {
        items.push(
            {label: "Split to the Left", disabled: !!blocked, hint: blocked ?? "This tab in a new section on the left", run: () => split(pane, "v", true)},
            {label: "Split Above", disabled: !!blocked, hint: blocked ?? "This tab in a new section above", run: () => split(pane, "h", true)},
        );
    }
    const others = sections().filter((x) => x !== sec);
    if (others.length > 0) {
        items.push({label: others.length === 1 ? "Move to the Other Section" : "Move to Next Section",
            hint: "Or drag the tab onto another section's tabs",
            run: () => moveTab(pane, sections()[(sections().indexOf(sec) + 1) % sections().length], null)});
    }
    if (parentOf(root, sec)) items.push({label: "Merge Section", hint: "Its tabs join the neighbouring section", run: () => merge(sec)});
    if (sections().length > 1) items.push({label: "Merge All (Restore)", shortcut: KEYS.expand, hint: "Every tab back in a single section", run: mergeAll});
    return items;
}

/** Items about the section's size. */
function sectionItems(sec: Section): MenuItem[] {
    if (sections().length < 2) return [];
    return [
        {label: maximized === sec ? "Restore Section" : "Maximize Section", run: () => toggleMaximize(sec)},
        {label: "Equalize Sizes", hint: "Every section the same size", run: equalize},
    ];
}

function reconnectItems(pane: Tab): MenuItem[] {
    const item = reconnect.menuItem(pane);
    return item ? [item, "-"] : [];
}

const refocus = () => !colorsEl && active?.term.focus();

const detachHint = "Hide it from this window; it keeps running. Get it back from the sidebar or with `ivpt a`.";

/** The menu of a tab in a section's strip. */
function tabMenu(pane: Tab, x: number, y: number): void {
    const sec = sectionOf(pane);
    if (!sec) return;
    showMenu(x, y, [
        {label: label(info(pane.id)), disabled: true, run: () => {}},
        "-",
        ...splitItems(pane),
        "-",
        ...sectionItems(sec),
        "-",
        ...reconnectItems(pane),
        {label: "Rename…", shortcut: pane === active ? KEYS.rename : undefined, run: () => startRename(pane.id)},
        {label: "Colours…", run: () => openColors(pane)},
        {label: "Duplicate", hint: "A new shell in the same folder, in this section", run: () => newTab(info(pane.id)?.cwd ?? "", undefined, sec)},
        "-",
        {label: "Detach (Keep Running)", hint: detachHint, run: () => closePane(pane, "detach")},
        ...(sec.tabs.length > 1 ? [{label: "Close Others", run: () => closeOthers(pane)}] : []),
        {label: "Close", shortcut: pane === active ? KEYS.closePane : undefined, danger: true, run: () => closePane(pane)},
    ], refocus);
}

/** The menu inside a terminal. */
function paneMenu(pane: Tab, x: number, y: number): void {
    const sec = sectionOf(pane);
    if (!sec) return;
    showMenu(x, y, [
        {label: "Copy", shortcut: KEYS.copy, disabled: !pane.term.hasSelection(), run: copy},
        {label: "Paste", shortcut: KEYS.paste, run: paste},
        {label: "Select All", shortcut: KEYS.all, run: () => pane.term.selectAll()},
        {label: "Clear Buffer", shortcut: KEYS.clear, run: () => pane.term.clear()},
        "-",
        ...splitItems(pane, false),
        "-",
        ...reconnectItems(pane),
        {label: "Find…", shortcut: KEYS.find, run: openFind},
        {label: "Rename…", shortcut: KEYS.rename, run: () => startRename(pane.id)},
        {label: "Colours…", run: () => openColors(pane)},
        "-",
        {label: "Detach (Keep Running)", hint: detachHint, run: () => closePane(pane, "detach")},
        {label: "Close", shortcut: KEYS.closePane, danger: true, run: () => closePane(pane)},
    ], refocus);
}

// ---------------------------------------------------------------- rendering

const info = (id: string) => sessions.find((s) => s.id === id);

/** Remote directories reported by OSC 7 while a session runs ssh, by session id. */
const remoteDirs = new Map<string, {remote: string; dir: string}>();
/** "user@host: ~/dir" — the title most shells set, remote ones included. */
const titleDir = /^[^\s@]+@[^\s:]+:\s*(\S.*)$/;

/** Where a session is: "⇄ user@host:dir" inside ssh, else its local folder. */
function where(s?: SessionInfo): string {
    if (!s) return "";
    if (s.remote) {
        const osc = remoteDirs.get(s.id);
        const dir = (osc?.remote === s.remote ? osc.dir : "") || titleDir.exec(s.title.trim())?.[1] || "";
        return `⇄ ${s.remote}${dir ? ":" + dir : ""}`;
    }
    return s.cwd ? shortPath(s.cwd) : "";
}
const shortPath = (p: string) => (home && p.startsWith(home) ? "~" + p.slice(home.length) : p);
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? "";
const shellName = (s: SessionInfo) => baseName(s.shell).replace(/\.exe$/i, "");

/** Display name: the user's name for the session, else its Term-N default. */
function label(s?: SessionInfo): string {
    if (!s) return "starting…";
    return s.name || s.defaultName || shellName(s) || "Term";
}

const moreIcon = `<svg viewBox="0 0 16 16"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>`;
const restoreIcon = `<svg viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M8 2.5v11"/></svg>`;
const plusIcon = `<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>`;
const closeIcon = `<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`;

function iconButton(icon: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = "icon-btn small";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.innerHTML = icon;
    btn.onclick = (e) => {
        e.stopPropagation();
        onClick();
    };
    return btn;
}

/** Where the top-left and top-right controls go: the sections touching those corners. */
function corner(n: Node, side: "left" | "right"): Section {
    if (n.kind === "section") return n;
    if (n.dir === "h") return corner(n.a, side);
    return corner(side === "left" ? n.a : n.b, side);
}

/** Sections whose strip runs along the top edge of the window: they drag the window. */
function topSections(n: Node): Section[] {
    if (n.kind === "section") return [n];
    return n.dir === "h" ? topSections(n.a) : [...topSections(n.a), ...topSections(n.b)];
}

function render(): void {
    // One tab strip per section
    const everything = allPanes();
    const top = new Set(topSections(shown()));
    const left = corner(shown(), "left");
    const right = corner(shown(), "right");
    for (const sec of sections()) {
        sec.el.classList.toggle("top", top.has(sec));
        sec.strip.classList.toggle("drag", top.has(sec));
        sec.strip.classList.toggle("top-left", sec === left);
        const tabs = sec.tabs.map((p) => tabItem(sec, p, everything.indexOf(p)));
        const add = iconButton(plusIcon, `New tab in this section (${KEYS.newTab})`, () => void newTab("", undefined, sec));
        add.classList.add("tab-new");
        const fill = document.createElement("div");
        fill.className = "strip-fill";
        const parts: HTMLElement[] = [];
        if (sec === left) parts.push(sidebarToggle);
        parts.push(...tabs, add);
        if (sec === maximized) {
            const others = sections().length - 1;
            const restore = iconButton(restoreIcon, "Restore: show the other sections again", () => toggleMaximize(sec));
            restore.classList.replace("small", "restore");
            restore.insertAdjacentText("beforeend", `+${others}`);
            parts.push(restore);
        }
        parts.push(fill);
        if (sec === right) parts.push(settingsOpen);
        if (sec === right && frameless()) parts.push(winControls);
        sec.strip.replaceChildren(...parts);
    }

    // Sidebar: this window, in tab and pane order
    listLocal.replaceChildren(...allPanes().map((p) => sessionItem(p.id, p)));

    // Sidebar: every other window
    const remote = sessions.filter((s) => s.window && s.window !== windowName);
    groupRemote.hidden = remote.length === 0;
    listRemote.replaceChildren(...remote.map((s) => sessionItem(s.id)));

    // Sidebar: running but shown in no window
    const background = sessions.filter((s) => !s.window && s.running);
    groupBg.hidden = background.length === 0;
    listBg.replaceChildren(...background.map((s) => sessionItem(s.id, undefined, true)));

    saveLayout();

    const n = sessions.length;
    $("session-count").textContent = `${n} session${n === 1 ? "" : "s"}`;

    void Window.SetTitle(active ? `${label(info(active.id))} — ivpterm` : "ivpterm");
}

function tabItem(sec: Section, pane: Tab, index: number): HTMLElement {
    const s = info(pane.id);
    const busy = pane !== sec.active && (pane.activity || pane.bell);
    const el = document.createElement("div");
    el.className = "tab" + (pane === sec.active ? " active" : "") + (busy ? " activity" : "") + (pane.exited ? " exited" : "");
    el.setAttribute("role", "tab");
    el.dataset.id = pane.id;
    el.draggable = renaming !== pane.id;
    el.ondragstart = (e) => {
        dragging = pane;
        e.dataTransfer?.setData("text/plain", pane.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    };
    el.ondragend = () => {
        dragging = null;
        document.querySelectorAll(".strip.drop").forEach((x) => x.classList.remove("drop"));
    };
    el.title = [label(s), where(s)].filter(Boolean).join(" — ");
    el.innerHTML = `<span class="label"></span>${index < 9 ? `<span class="index">${isMac ? "⌘" : "Alt+"}${index + 1}</span>` : ""}<button class="icon-btn small close" title="Close (${KEYS.closePane})">${closeIcon}</button>`;
    const lbl = el.querySelector<HTMLElement>(".label")!;
    if (renaming === pane.id && renameIn === "tab") lbl.appendChild(renameInput(pane.id));
    else lbl.textContent = label(s);
    el.onmousedown = (e) => {
        // Right-click (or Ctrl+click on macOS): the menu only, the tab stays as it is.
        if (e.button === 2 || (isMac && e.ctrlKey) || (e.target as Element).closest(".close, input")) return;
        if (e.button === 1) {
            e.preventDefault();
            closePane(pane);
        } else show(pane);
    };
    el.ondblclick = (e) => !(e.target as Element).closest(".close, input") && startRename(pane.id, "tab");
    onMenu(el, (x, y) => tabMenu(pane, x, y));
    el.querySelector<HTMLButtonElement>(".close")!.onclick = () => closePane(pane);
    return el;
}

function renameInput(id: string): HTMLInputElement {
    const s = info(id);
    const input = document.createElement("input");
    input.className = "rename-input";
    input.value = s?.name || s?.title || "";
    input.onkeydown = (e) => {
        if (e.key === "Enter") finishRename(id, input.value);
        if (e.key === "Escape") finishRename(id, null);
        e.stopPropagation();
    };
    input.onblur = () => finishRename(id, input.value);
    queueMicrotask(() => {
        input.focus();
        input.select();
    });
    return input;
}

function sessionItem(id: string, tab?: Tab, background = false): HTMLLIElement {
    const s = info(id);
    const li = document.createElement("li");
    li.className = "session";
    if (tab && tab === active) li.classList.add("active");
    if (tab?.exited || (s && !s.running)) li.classList.add("exited");
    if (tab?.bell) li.classList.add("bell");
    else if (tab?.activity) li.classList.add("activity");

    li.innerHTML = `<span class="dot"></span><span class="title"></span><span class="meta"></span>`;
    const title = li.querySelector<HTMLElement>(".title")!;
    const meta = li.querySelector<HTMLElement>(".meta")!;
    const at = where(s);
    meta.textContent = at ? `\u200e${at}` : "";
    if (s?.remote) li.classList.add("remote");
    if (s?.clients?.includes("cli")) {
        li.classList.add("remote-client");
        li.title = "Also attached from a terminal (ivpt a)";
    }
    meta.title = s?.remote ? `Connected to ${s.remote} (local folder: ${s.cwd})` : s?.cwd ?? "";

    if (renaming === id && renameIn === "sidebar") {
        title.appendChild(renameInput(id));
    } else {
        title.textContent = label(s);
    }

    const more = iconButton(moreIcon, "More…", () => {
        const r = more.getBoundingClientRect();
        sessionMenu(id, tab, background, r.left, r.bottom + 2);
    });
    more.classList.add("more");
    li.appendChild(more);
    li.ondblclick = () => startRename(id);
    onMenu(li, (x, y) => sessionMenu(id, tab, background, x, y));
    li.onclick = () => {
        if (tab) focusPane(tab);
        else if (background && s) void newTab("", s);
        else void API.Focus(id);
    };
    return li;
}

/** The ⋯ / right-click menu of a sidebar entry. */
function sessionMenu(id: string, tab: Tab | undefined, background: boolean, x: number, y: number): void {
    const s = info(id);
    const close: MenuItem = {label: "Close Session", hint: "End the shell and everything running in it", danger: true,
        run: () => (tab ? closePane(tab) : void API.Close(id))};
    let items: MenuItem[];
    if (tab) {
        items = [
            {label: "Show", run: () => focusPane(tab)},
            {label: "Rename…", shortcut: KEYS.rename, run: () => startRename(id, "sidebar")},
            {label: "Colours…", run: () => openColors(tab)},
            "-",
            ...splitItems(tab),
            "-",
            {label: "Detach (Keep Running)", hint: detachHint, run: () => closePane(tab, "detach")},
            close,
        ];
    } else if (background) {
        items = [
            {label: "Open in This Window", hint: "As a tab of the current section", run: () => s && newTab("", s)},
            {label: "Rename…", run: () => startRename(id)},
            "-",
            close,
        ];
    } else {
        items = [
            {label: "Show in Its Window", run: () => void API.Focus(id)},
            {label: "Rename…", run: () => startRename(id)},
            "-",
            close,
        ];
    }
    showMenu(x, y, items, refocus);
}

/** Renames a session in place: in its tab, or in the sidebar. */
function startRename(id: string, where: "tab" | "sidebar" = findPane(id) ? "tab" : "sidebar"): void {
    if (!id) return;
    if (where === "sidebar" && !prefs.sidebarVisible) toggleSidebar();
    renaming = id;
    renameIn = where;
    render();
}

function finishRename(id: string, value: string | null): void {
    if (renaming !== id) return;
    renaming = null;
    if (value !== null) void API.Rename(id, value.trim());
    render();
    active?.term.focus();
}

// ---------------------------------------------------------------- sidebar

function applySidebar(): void {
    appEl.classList.toggle("sidebar-hidden", !prefs.sidebarVisible);
    document.documentElement.style.setProperty("--sidebar-w", `${prefs.sidebarWidth}px`);
}

function toggleSidebar(): void {
    prefs.sidebarVisible = !prefs.sidebarVisible;
    savePrefs(prefs);
    applySidebar();
}

function setupResizer(): void {
    const handle = $("sidebar-resizer");
    handle.onmousedown = (e) => {
        e.preventDefault();
        handle.classList.add("dragging");
        const move = (ev: MouseEvent) => {
            prefs.sidebarWidth = Math.max(180, Math.min(420, ev.clientX));
            applySidebar();
        };
        const up = () => {
            handle.classList.remove("dragging");
            savePrefs(prefs);
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
    };
}

// ---------------------------------------------------------------- find

function openFind(): void {
    findbar.hidden = false;
    findInput.focus();
    findInput.select();
}

function find(backwards = false): void {
    if (!active || !findInput.value) return;
    const opts = {decorations: {matchOverviewRuler: "#7aa2ff", activeMatchColorOverviewRuler: "#ffcb6b", activeMatchBackground: "#ffcb6b55", matchBackground: "#7aa2ff33"}};
    if (backwards) active.search.findPrevious(findInput.value, opts);
    else active.search.findNext(findInput.value, opts);
}

function closeFind(): void {
    findbar.hidden = true;
    active?.search.clearDecorations();
    active?.term.focus();
}

// ---------------------------------------------------------------- menu actions

/** The terminal look for a pane: Settings defaults plus the pane's own colours. */
function look(pane?: Tab): TabLook {
    const scheme = getScheme(prefs.scheme);
    let theme = {...scheme.term};
    const own = pane?.colors ?? {fg: "", bg: ""};
    const bg = own.bg || String(scheme.term.background);
    let fgSet = own.fg || prefs.fgColor;
    // A custom background with no custom font colour: keep the text readable.
    if (own.bg && !own.fg && Math.abs(luminance(bg) - luminance(fgSet || String(scheme.term.foreground))) < 0.3) {
        fgSet = luminance(bg) > 0.5 ? "#1d2129" : "#e6e8ec";
    }
    const fg = fgSet || String(scheme.term.foreground);
    if (own.bg) theme.background = theme.cursorAccent = bg;
    if (fgSet) theme.foreground = theme.cursor = fgSet;
    if (prefs.mono) theme = {...theme, ...monochrome(bg, fg)};
    // Glow: transparent canvas over the container's background, so the
    // drop-shadow follows the glyphs instead of outlining the whole rectangle.
    if (prefs.crt) theme.background = "rgba(0,0,0,0)";
    return {
        fontSize: prefs.fontSize,
        fontFamily: fontStack(prefs.fontFamily, prefs.customFont),
        theme,
    };
}

/** Applies a pane's look, including the container background and glow it sits on. */
function applyPaneLook(pane: Tab): void {
    const l = look(pane);
    pane.setLook(l);
    const s = pane.el.style;
    if (pane.colors.bg) s.setProperty("--bg", pane.colors.bg);
    else s.removeProperty("--bg");
    const fg = String(l.theme.foreground ?? "").slice(0, 7);
    if (pane.colors.fg || pane.colors.bg) {
        s.setProperty("--glow", fg);
        s.setProperty("--glow-soft", `${fg}66`);
    } else {
        s.removeProperty("--glow");
        s.removeProperty("--glow-soft");
    }
}

/** Applies the current prefs to the chrome and every terminal in this window. */
function applyLook(): void {
    const scheme = getScheme(prefs.scheme);
    applyUi(scheme);
    // Phosphor glow is a property of the terminal text only, never the chrome.
    const glow = (prefs.fgColor || String(scheme.term.foreground)).slice(0, 7);
    const root = document.documentElement;
    root.classList.toggle("crt", prefs.crt);
    root.style.setProperty("--glow", glow);
    root.style.setProperty("--glow-soft", `${glow}66`);
    allPanes().forEach(applyPaneLook);
}

// ---------------------------------------------------------------- session colours

let colorsEl: HTMLElement | null = null;

function swatch(color: string, title: string, selected: boolean, onPick: () => void, cls = ""): HTMLButtonElement {
    const b = document.createElement("button");
    b.className = `swatch ${cls}`.trim();
    b.title = title;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(selected));
    b.setAttribute("aria-label", title);
    if (color) b.style.background = color;
    b.onclick = onPick;
    return b;
}

function closeColors(): void {
    colorsEl?.remove();
    colorsEl = null;
    active?.term.focus();
}

/** Opens the colour panel for one session: font and background over the Settings defaults. */
function openColors(target: Tab | null | undefined): void {
    if (!target) return;
    const pane: Tab = target;
    closeMenu();
    colorsEl?.remove();
    const el = document.createElement("div");
    el.className = "modal-backdrop";
    el.innerHTML = `
        <div class="modal small" role="dialog" aria-modal="true" aria-labelledby="colors-title">
            <header class="modal-head">
                <h2 id="colors-title"></h2>
                <button class="icon-btn" data-close aria-label="Close"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
            </header>
            <div class="modal-body">
                <p class="note">Only this session. Everything you leave on <b>Default</b> follows Settings.</p>
                <section class="field"><span class="label">Font colour</span><div class="swatches" data-fg role="radiogroup"></div></section>
                <section class="field"><span class="label">Background</span><div class="swatches" data-bg role="radiogroup"></div></section>
                <pre class="preview session-preview"></pre>
            </div>
            <footer class="modal-foot">
                <button class="btn" data-reset>Reset to defaults</button>
                <button class="btn primary" data-close>Done</button>
            </footer>
        </div>`;
    document.body.appendChild(el);
    colorsEl = el;

    const set = (patch: Partial<Tab["colors"]>) => {
        pane.colors = {...pane.colors, ...patch};
        if (pane.id) void API.SetColors(pane.id, pane.colors.fg, pane.colors.bg);
        applyPaneLook(pane);
        draw();
        render();
    };

    const picker = (value: string, title: string, onInput: (v: string) => void, selected: boolean) => {
        const label = document.createElement("label");
        label.className = "swatch custom";
        label.title = title;
        label.setAttribute("aria-checked", String(selected));
        if (selected) label.style.background = value;
        const input = document.createElement("input");
        input.type = "color";
        input.value = value || "#808080";
        input.setAttribute("aria-label", title);
        input.oninput = () => onInput(input.value);
        label.appendChild(input);
        return label;
    };

    function draw(): void {
        const name = label(info(pane.id));
        el.querySelector("#colors-title")!.textContent = `Colours — ${name}`;
        const {fg, bg} = pane.colors;
        const fgList = Array.from(new Set([...PHOSPHORS.map((p) => p.color), ...SESSION_FG]));
        const fgOther = !!fg && !fgList.includes(fg);
        el.querySelector("[data-fg]")!.replaceChildren(
            swatch("", "Default (from Settings)", !fg, () => set({fg: ""}), "default"),
            ...fgList.map((c) => swatch(c, PHOSPHORS.find((p) => p.color === c)?.name ?? c, fg === c, () => set({fg: c}))),
            picker(fg, "Pick any font colour…", (v) => set({fg: v}), fgOther),
        );
        const bgOther = !!bg && !SESSION_BG.some((b) => b.color === bg);
        el.querySelector("[data-bg]")!.replaceChildren(
            swatch("", "Default (from Settings)", !bg, () => set({bg: ""}), "default"),
            ...SESSION_BG.map((b) => swatch(b.color, b.name, bg === b.color, () => set({bg: b.color}))),
            picker(bg, "Pick any background…", (v) => set({bg: v}), bgOther),
        );
        const t = look(pane).theme;
        const pre = el.querySelector<HTMLElement>(".session-preview")!;
        pre.style.background = pane.colors.bg || getComputedStyle(document.documentElement).getPropertyValue("--bg");
        pre.style.color = String(t.foreground);
        pre.style.fontFamily = fontStack(prefs.fontFamily, prefs.customFont);
        pre.textContent = `you@mac ~/dev/ivp-term ❯ echo "${name}"\n${name}\n> >> => __ -- ~ | {} []`;
    }
    draw();

    el.onmousedown = (e) => {
        if (e.target === el) closeColors();
    };
    el.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((b) => (b.onclick = closeColors));
    el.querySelector<HTMLButtonElement>("[data-reset]")!.onclick = () => set({fg: "", bg: ""});
    el.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            e.preventDefault();
            closeColors();
        }
        e.stopPropagation();
    });
    el.querySelector<HTMLButtonElement>(".swatch[aria-checked=true]")?.focus();
}

// ---------------------------------------------------------------- title bar (Linux)

/** Linux, when chosen in Settings: no system title bar; the strips drag the window and carry its buttons. */
function frameless(): boolean {
    return isLinux && prefs.hideTitleBar;
}

let framelessApplied = false; // windows open with the system title bar
function applyTitleBar(): void {
    const on = frameless();
    appEl.classList.toggle("frameless", on);
    if (framelessApplied === on) return;
    framelessApplied = on;
    if (isLinux) void Window.SetFrameless(on);
    if (!restoring) render();
}

function setupTitleBar(): void {
    winControls.querySelectorAll<HTMLButtonElement>("[data-win]").forEach((btn) => {
        btn.onclick = () => {
            if (btn.dataset.win === "min") void Window.Minimise();
            else if (btn.dataset.win === "max") void Window.ToggleMaximise();
            else void Window.Close();
        };
    });
    // Double-click on an empty part of a strip, like on a title bar.
    document.addEventListener("dblclick", (e) => {
        if (!frameless()) return;
        const t = e.target as HTMLElement;
        if (t.closest(".strip-fill") || t.matches(".strip, .sidebar-head")) void Window.ToggleMaximise();
    });
}

function updatePrefs(patch: Partial<typeof prefs>): void {
    prefs = {...prefs, ...patch};
    savePrefs(prefs);
    applyLook();
    applyTitleBar();
    renderSettings();
}

function setFontSize(size: number): void {
    updatePrefs({fontSize: Math.max(8, Math.min(32, size))});
}

// ---------------------------------------------------------------- settings

const settingsEl = $("settings");
const fontSelect = $<HTMLSelectElement>("set-font");
const fontCustom = $<HTMLInputElement>("set-font-custom");
const sizeInput = $<HTMLInputElement>("set-size");
const schemesEl = $("set-schemes");
const previewEl = $("set-preview");

function setupSettings(): void {
    fontSelect.replaceChildren(
        ...FONTS.map((f) => new Option(f.label, f.id)),
        new Option("Custom…", "custom"),
    );
    fontSelect.onchange = () => updatePrefs({fontFamily: fontSelect.value});
    fontCustom.oninput = () => updatePrefs({customFont: fontCustom.value});
    sizeInput.oninput = () => setFontSize(Number(sizeInput.value));
    settingsOpen.onclick = openSettings;
    $("settings-close").onclick = closeSettings;
    $("settings-done").onclick = closeSettings;
    $("settings-reset").onclick = () => updatePrefs({
        fontSize: defaults.fontSize, fontFamily: defaults.fontFamily,
        customFont: defaults.customFont, scheme: defaults.scheme,
        fgColor: defaults.fgColor, crt: defaults.crt, mono: defaults.mono,
    });
    const titleBar = $<HTMLInputElement>("set-titlebar");
    $("set-titlebar-row").hidden = !isLinux;
    titleBar.onchange = () => updatePrefs({hideTitleBar: titleBar.checked});
    const fgInput = $<HTMLInputElement>("set-fg");
    fgInput.oninput = () => updatePrefs({fgColor: fgInput.value});
    const crt = $<HTMLInputElement>("set-crt");
    crt.onchange = () => updatePrefs({crt: crt.checked});
    const mono = $<HTMLInputElement>("set-mono");
    mono.onchange = () => updatePrefs({mono: mono.checked});
    settingsEl.onmousedown = (e) => {
        if (e.target === settingsEl) closeSettings();
    };
    // Listen on the document: re-rendering the scheme list can drop focus
    // out of the dialog, and Escape must still close it.
    document.addEventListener("keydown", (e) => {
        if (!settingsEl.hidden && e.key === "Escape") {
            e.preventDefault();
            closeSettings();
        }
    }, true);
    previewEl.innerHTML = [
        `<span data-c="green">you@mac</span> <span data-c="blue">~/dev/ivp-term</span> <span data-c="magenta">main</span> ❯ ls`,
        `<span data-c="blue">build</span>  <span data-c="blue">frontend</span>  <span data-c="green">ivpterm</span>  README.md`,
        `<span data-c="red">error</span> <span data-c="yellow">warning</span> <span data-c="cyan">info</span> <span data-c="brightBlack">debug</span>`,
    ].join("\n");
}

function renderSettings(): void {
    if (settingsEl.hidden) return;
    const scheme = getScheme(prefs.scheme);
    fontSelect.value = prefs.fontFamily;
    fontCustom.hidden = prefs.fontFamily !== "custom";
    if (document.activeElement !== fontCustom) fontCustom.value = prefs.customFont;
    sizeInput.value = String(prefs.fontSize);
    $("set-size-value").textContent = `${prefs.fontSize} px`;

    const card = (sc: Scheme) => {
        const btn = document.createElement("button");
        btn.className = "scheme";
        btn.setAttribute("role", "radio");
        btn.setAttribute("aria-checked", String(sc.id === scheme.id));
        btn.style.background = sc.term.background!;
        btn.style.color = sc.term.foreground!;
        btn.innerHTML = `<span class="name"></span><span class="swatches">${
            (["red", "green", "yellow", "blue", "magenta", "cyan"] as const)
                .map((c) => `<span style="background:${sc.term[c]}"></span>`).join("")}</span>`;
        btn.querySelector(".name")!.textContent = sc.name;
        btn.onclick = () => {
            updatePrefs({scheme: sc.id});
            settingsEl.querySelector<HTMLButtonElement>('.scheme[aria-checked="true"]')?.focus();
        };
        return btn;
    };
    schemesEl.replaceChildren(...SCHEMES.map(card));
    $<HTMLInputElement>("set-crt").checked = prefs.crt;
    $<HTMLInputElement>("set-mono").checked = prefs.mono;
    $<HTMLInputElement>("set-titlebar").checked = prefs.hideTitleBar;

    // Font colour: the scheme's own, a phosphor preset, or any colour.
    const presets = [{name: "Default", hint: "From the scheme", color: ""}, ...PHOSPHORS];
    $("set-fg-presets").replaceChildren(...presets.map((p) => {
        const b = document.createElement("button");
        b.className = p.color ? "fg-preset" : "fg-preset default";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(prefs.fgColor.toLowerCase() === p.color));
        const c = p.color || String(scheme.term.foreground);
        b.innerHTML = `<span class="dot"></span><span class="txt"><span class="name"></span><span class="hint"></span></span>`;
        const dot = b.querySelector<HTMLElement>(".dot")!;
        dot.style.background = c;
        dot.style.boxShadow = p.color ? `0 0 6px ${c}, 0 0 12px ${c}88` : "none";
        const name = b.querySelector<HTMLElement>(".name")!;
        name.textContent = p.name;
        if (p.color) {
            name.style.color = c;
            name.style.textShadow = `0 0 4px ${c}aa`;
        }
        b.querySelector(".hint")!.textContent = p.hint;
        b.onclick = () => updatePrefs({fgColor: p.color});
        return b;
    }));
    const fgInput = $<HTMLInputElement>("set-fg");
    if (document.activeElement !== fgInput) fgInput.value = (prefs.fgColor || String(scheme.term.foreground)).slice(0, 7);

    const t = scheme.term as Record<string, string>;
    previewEl.style.background = t.background;
    const lk = look().theme as Record<string, string>;
    const fgc = prefs.fgColor || t.foreground;
    previewEl.style.color = fgc;
    previewEl.style.textShadow = prefs.crt ? `0 0 2px ${fgc}, 0 0 6px ${fgc}66` : "";
    previewEl.style.fontFamily = fontStack(prefs.fontFamily, prefs.customFont);
    previewEl.style.fontSize = `${prefs.fontSize}px`;
    previewEl.querySelectorAll<HTMLElement>("[data-c]").forEach((el) => (el.style.color = lk[el.dataset.c!]));
}

function openSettings(): void {
    settingsEl.hidden = false;
    renderSettings();
    fontSelect.focus();
}

function closeSettings(): void {
    settingsEl.hidden = true;
    active?.term.focus();
}


async function copy(): Promise<void> {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement) {
        await Clipboard.SetText(el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0));
    } else if (active?.term.hasSelection()) {
        await Clipboard.SetText(active.term.getSelection());
    }
}

async function paste(): Promise<void> {
    const text = await Clipboard.Text();
    const el = document.activeElement;
    if (el instanceof HTMLInputElement) {
        el.setRangeText(text, el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
        el.dispatchEvent(new Event("input"));
    } else {
        active?.term.paste(text);
    }
}

const actions: Record<string, () => unknown> = {
    "new-tab": () => newTab(),
    "duplicate-tab": () => newTab(active ? info(active.id)?.cwd ?? "" : ""),
    "close-tab": () => closePane(active ?? undefined),
    "close-pane": () => closePane(active ?? undefined),
    "detach-pane": () => closePane(active ?? undefined, "detach"),
    "split-vertical": () => split(active, "v"),
    "split-horizontal": () => split(active, "h"),
    "expand": mergeAll,
    "merge-section": () => merge(current),
    "maximize-section": () => toggleMaximize(current),
    "equalize": equalize,
    "next-pane": () => cyclePane(1),
    "prev-pane": () => cyclePane(-1),
    "rename-tab": () => active && startRename(active.id),
    "session-colors": () => openColors(active),
    "copy": copy,
    "paste": paste,
    "select-all": () => active?.term.selectAll(),
    "clear": () => active?.term.clear(),
    "find": openFind,
    "find-next": () => find(),
    "toggle-sidebar": toggleSidebar,
    "settings": openSettings,
    "font-bigger": () => setFontSize(prefs.fontSize + 1),
    "font-smaller": () => setFontSize(prefs.fontSize - 1),
    "font-reset": () => setFontSize(DEFAULT_FONT_SIZE),
    "next-tab": () => cycle(1),
    "prev-tab": () => cycle(-1),
};
for (let i = 1; i <= 9; i++) actions[`select-tab-${i}`] = () => {
    const all = allPanes();
    show(i === 9 ? all[all.length - 1] : all[i - 1]);
};

// ---------------------------------------------------------------- boot

async function boot(): Promise<void> {
    if (isMac) appEl.classList.add("is-mac");
    applyLook();
    setupTitleBar();
    applyTitleBar();
    applySidebar();
    setupResizer();
    setupSettings();

    // Settings changed in another window: follow along.
    window.addEventListener("storage", (e) => {
        if (e.key !== PREFS_KEY) return;
        prefs = loadPrefs();
        applySidebar();
        applyLook();
        applyTitleBar();
        renderSettings();
    });

    [windowName, home] = await Promise.all([Window.Name(), API.HomeDir()]);
    $("app-version").textContent = "v" + (await API.Version());

    WailsEvents.On(Events.Data, (e) => {
        const {id, data} = e.data as DataEvent;
        const tab = findPane(id);
        if (!tab) {
            if (creating > 0) early.set(id, [...(early.get(id) ?? []), decoder(data)]);
            return;
        }
        tab.write(decoder(data));
        if (sectionOf(tab)?.active !== tab && !tab.activity && Date.now() > (quietUntil.get(tab) ?? 0)) {
            tab.activity = true;
            render();
        }
    });

    WailsEvents.On(Events.Reset, (e) => {
        const {id} = e.data as {id: string};
        findPane(id)?.term.reset();
    });

    WailsEvents.On(Events.Exit, (e) => {
        const {id, code} = e.data as ExitEvent;
        const tab = findPane(id);
        if (!tab) return;
        // 0: the shell exited normally; -1: the session was closed elsewhere (e.g. `ivpterm kill`).
        if (code === 0 || code === -1) closePane(tab, "gone");
        else tab.markExited();
    });

    WailsEvents.On(Events.SessionsChanged, (e) => {
        sessions = (e.data as SessionInfo[]) ?? [];
        for (const p of allPanes()) if (p.id) reconnect.update(p, info(p.id));
        render();
    });

    WailsEvents.On(Events.FocusSession, (e) => {
        const t = e.data as TargetEvent;
        if (t.window === windowName && t.id) focusPane(findPane(t.id));
    });

    WailsEvents.On(Events.MenuAction, (e) => {
        const t = e.data as TargetEvent;
        if (t.window === windowName && t.action) {
            closeMenu();
            void actions[t.action]?.();
        }
    });

    sidebarToggle.onclick = toggleSidebar;
    $("sidebar-new").onclick = () => newTab();
    $("find-next").onclick = () => find();
    $("find-prev").onclick = () => find(true);
    $("find-close").onclick = closeFind;
    findInput.onkeydown = (e) => {
        if (e.key === "Enter") find(e.shiftKey);
        if (e.key === "Escape") closeFind();
    };

    new ResizeObserver(() => sections().forEach((s) => s.active?.refit())).observe(terminalsEl);
    layout();

    sessions = ((await API.List()) ?? []) as SessionInfo[];
    // Sessions still running from before (the app was quit or its windows closed):
    // show them again as tabs. Otherwise start a fresh shell.
    const running = ((await API.ClaimRunning(windowName)) ?? []) as SessionInfo[];
    if (running.length === 0) await newTab();
    for (const s of running) await newTab("", s);
    if (running.length > 0) {
        show(allPanes()[0]);
        restoreLayout();
    }
    restoring = false;
    saveLayout();
}

void boot();
