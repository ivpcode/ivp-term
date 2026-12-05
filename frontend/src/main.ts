import "@xterm/xterm/css/xterm.css";
import "@fontsource/vt323";
import "./style.css";
import {Clipboard, Events as WailsEvents, System, Window} from "@wailsio/runtime";
import {TerminalService as API} from "../bindings/github.com/ivpcode/ivp-term";
import {Tab} from "./tab";
import {closeMenu, showMenu, type MenuItem} from "./contextmenu";
import {DEFAULT_FONT_SIZE, PREFS_KEY, defaults, loadPrefs, savePrefs} from "./prefs";
import {FONTS, PHOSPHORS, SCHEMES, SESSION_BG, SESSION_FG, applyUi, fontStack, getScheme, luminance, monochrome, type Scheme} from "./theme";
import type {TabLook} from "./tab";
import {Events, type DataEvent, type ExitEvent, type SessionInfo, type TargetEvent} from "./types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const appEl = $("app");
const terminalsEl = $("terminals");
const tabsEl = $("tabs");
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
let prefs = loadPrefs();
const decoder = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

let windowName = "";
let home = "";
let renaming: string | null = null;
let sessions: SessionInfo[] = [];

// PTY output can arrive before Create() resolves with the new id: park it.
let creating = 0;
const early = new Map<string, Uint8Array[]>();

// ---------------------------------------------------------------- tabs and panes

/** "" until the first split; then every later split in the tab follows it. */
type Dir = "" | "v" | "h";

/** A tab: one or more panes laid out in a single row (v) or column (h). */
interface TabGroup {
    el: HTMLDivElement;
    panes: Tab[];
    dir: Dir;
    focus: Tab | null;
}

let tabs: TabGroup[] = [];
let current: TabGroup | null = null; // the visible tab
let active: Tab | null = null; // the focused pane of the visible tab
const weights = new WeakMap<Tab, number>(); // relative pane sizes
// Where each pane's tab stood before it was split in, so Expand can put it back.
const ranks = new WeakMap<Tab, number>();
// Panes that just changed size: the shell redraws its prompt, which is not "activity".
const quietUntil = new WeakMap<Tab, number>();

/** Numbers every pane by tab order; panes already in a split keep their relative order. */
function rememberOrder(): void {
    let n = 0;
    for (const g of tabs) {
        const ordered = g.panes.length > 1 ? [...g.panes].sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0)) : g.panes;
        for (const p of ordered) ranks.set(p, n++);
    }
}

const allPanes = () => tabs.flatMap((g) => g.panes);
const findPane = (id: string) => allPanes().find((p) => p.id === id);
const groupOf = (p: Tab) => tabs.find((g) => g.panes.includes(p));

/** Opens a tab: a new shell, or `existing`, a session that is already running. */
async function newTab(cwd = "", existing?: SessionInfo): Promise<void> {
    const el = document.createElement("div");
    el.className = "tabgroup";
    terminalsEl.appendChild(el);
    const group: TabGroup = {el, panes: [], dir: "", focus: null};
    tabs.push(group);
    await addPane(group, cwd, null, existing);
}

/** The tab that a split brings in when none is named: the next one, else the previous. */
function neighbour(group: TabGroup): TabGroup | undefined {
    const i = tabs.indexOf(group);
    return tabs[i + 1] ?? tabs[i - 1];
}

/**
 * Splits the current tab by moving another existing tab into it, beside the focused pane
 * (vertical: side by side, horizontal: stacked). No new shell is started. The tab's first
 * split fixes its direction. Expand turns the panes back into separate tabs.
 */
function split(dir: "v" | "h", source?: TabGroup): void {
    const target = current;
    if (!target) return;
    const from = source && source !== target ? source : neighbour(target);
    if (!from || from === target || from.panes.length === 0) return;
    rememberOrder();
    if (!target.dir) target.dir = dir;
    const at = target.focus ? target.panes.indexOf(target.focus) + 1 : target.panes.length;
    target.panes.splice(at, 0, ...from.panes);
    target.panes.forEach((p) => weights.set(p, 1));
    target.focus = from.focus ?? from.panes[0];
    from.panes = [];
    from.el.remove();
    tabs.splice(tabs.indexOf(from), 1);
    layout(target);
    activate(target);
}

function makeGroup(panes: Tab[], at: number): TabGroup {
    const el = document.createElement("div");
    el.className = "tabgroup";
    terminalsEl.appendChild(el);
    const group: TabGroup = {el, panes, dir: "", focus: panes[0] ?? null};
    panes.forEach((p) => weights.set(p, 1));
    tabs.splice(at, 0, group);
    layout(group);
    return group;
}

/** Undoes the splits: every pane of the tab goes back to its own tab, in order. */
function expand(group: TabGroup | null | undefined): void {
    if (!group || group.panes.length < 2) return;
    const focus = group.focus;
    // Back to the order the tabs had before they were split together.
    const [first, ...rest] = [...group.panes].sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0));
    group.panes = [first];
    group.dir = "";
    group.focus = first;
    weights.set(first, 1);
    layout(group);
    let at = tabs.indexOf(group) + 1;
    for (const p of rest) makeGroup([p], at++);
    focusPane(focus ?? first);
}

/** Takes one pane out of a split into a tab of its own, right after it. */
function detach(pane: Tab): void {
    const group = groupOf(pane);
    if (!group || group.panes.length < 2) return;
    group.panes.splice(group.panes.indexOf(pane), 1);
    if (group.panes.length === 1) group.dir = "";
    if (group.focus === pane) group.focus = group.panes[0];
    group.panes.forEach((p) => weights.set(p, 1));
    layout(group);
    makeGroup([pane], tabs.indexOf(group) + 1);
    focusPane(pane);
}

async function addPane(group: TabGroup, cwd: string, after: Tab | null, existing?: SessionInfo): Promise<void> {
    const pane: Tab = new Tab(group.el, look(), isMac, {
        onInput: (d) => {
            if (pane.exited) return closePane(pane, "gone");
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
        onFocus: () => {
            // Look the tab up: splits and Expand move panes between tabs.
            const g = groupOf(pane);
            if (!g || (g.focus === pane && active === pane)) return;
            g.focus = pane;
            if (current === g) {
                active = pane;
                pane.activity = pane.bell = false;
                render();
            }
        },
    });
    pane.el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        focusPane(pane);
        paneMenu(pane, e.clientX, e.clientY);
    });
    const at = after ? group.panes.indexOf(after) + 1 : group.panes.length;
    group.panes.splice(at, 0, pane);
    // A new pane resets the tab to equal sizes.
    group.panes.forEach((p) => weights.set(p, 1));
    group.focus = pane;
    layout(group);
    activate(group);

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

/** Puts a tab's panes in order with draggable dividers between them. */
function layout(group: TabGroup): void {
    group.el.classList.toggle("h", group.dir === "h");
    group.el.classList.toggle("multi", group.panes.length > 1);
    const children: HTMLElement[] = [];
    group.panes.forEach((p, i) => {
        if (i > 0) children.push(divider(group, i));
        p.el.style.flex = `${weights.get(p) ?? 1} 1 0`;
        children.push(p.el);
    });
    group.el.replaceChildren(...children);
    const until = Date.now() + 1500;
    group.panes.forEach((p) => quietUntil.set(p, until));
    requestAnimationFrame(() => group.panes.forEach((p) => p.refit()));
}

function divider(group: TabGroup, i: number): HTMLElement {
    const d = document.createElement("div");
    d.className = "divider";
    d.onmousedown = (e) => {
        e.preventDefault();
        const a = group.panes[i - 1];
        const b = group.panes[i];
        const horizontal = group.dir === "h";
        const size = (el: HTMLElement) => (horizontal ? el.offsetHeight : el.offsetWidth);
        const start = horizontal ? e.clientY : e.clientX;
        const sa = size(a.el);
        const sb = size(b.el);
        const total = (weights.get(a) ?? 1) + (weights.get(b) ?? 1);
        d.classList.add("dragging");
        document.body.classList.add(horizontal ? "resizing-h" : "resizing-v");
        const move = (ev: MouseEvent) => {
            const delta = (horizontal ? ev.clientY : ev.clientX) - start;
            const na = Math.max(60, Math.min(sa + sb - 60, sa + delta));
            weights.set(a, (total * na) / (sa + sb));
            weights.set(b, (total * (sa + sb - na)) / (sa + sb));
            a.el.style.flex = `${weights.get(a)} 1 0`;
            b.el.style.flex = `${weights.get(b)} 1 0`;
            a.refit();
            b.refit();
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

function activate(group: TabGroup | undefined): void {
    if (!group) return;
    if (current && current !== group) current.el.classList.remove("active");
    current = group;
    group.panes.forEach((p) => (p.activity = p.bell = false));
    group.el.classList.add("active");
    active = group.focus ?? group.panes[0] ?? null;
    group.panes.forEach((p) => p.refit());
    active?.focus();
    render();
}

function focusPane(pane: Tab | undefined): void {
    const group = pane && groupOf(pane);
    if (!group) return;
    group.focus = pane;
    activate(group);
    // A native menu hands focus back to the old pane when it closes: take it again.
    setTimeout(() => current === group && group.focus === pane && pane.term.focus(), 80);
}

/**
 * Removes a pane. "kill" ends its session (Close Pane, Close Tab), "detach" leaves
 * it running in the background, "gone" is for a session that already ended.
 */
function closePane(pane: Tab | undefined, how: "kill" | "detach" | "gone" = "kill"): void {
    const group = pane && groupOf(pane);
    if (!pane || !group) return;
    const idx = group.panes.indexOf(pane);
    if (pane.id && how === "kill") void API.Close(pane.id);
    if (pane.id && how === "detach") void API.Detach(pane.id);
    pane.dispose();
    group.panes.splice(idx, 1);
    if (group.panes.length === 0) return removeTab(group);
    // Back to a single pane: the next split may choose a new orientation.
    if (group.panes.length === 1) group.dir = "";
    group.panes.forEach((p) => weights.set(p, 1));
    if (group.focus === pane) group.focus = group.panes[Math.max(0, idx - 1)];
    layout(group);
    if (current === group) activate(group);
    else render();
}

function closeTab(group: TabGroup | null | undefined): void {
    if (!group) return;
    for (const p of group.panes) {
        if (p.id) void API.Close(p.id);
        p.dispose();
    }
    group.panes = [];
    removeTab(group);
}

function removeTab(group: TabGroup): void {
    const idx = tabs.indexOf(group);
    if (idx < 0) return;
    group.el.remove();
    tabs.splice(idx, 1);
    if (tabs.length === 0) {
        void Window.Close();
        return;
    }
    if (current === group) {
        current = null;
        activate(tabs[Math.min(idx, tabs.length - 1)]);
    }
    render();
}

function cycle(delta: number): void {
    if (!current || tabs.length < 2) return;
    const i = (tabs.indexOf(current) + delta + tabs.length) % tabs.length;
    activate(tabs[i]);
}

function moveTab(group: TabGroup, delta: number): void {
    const i = tabs.indexOf(group);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= tabs.length) return;
    [tabs[i], tabs[j]] = [tabs[j], tabs[i]];
    render();
}

function closeOtherTabs(keep: TabGroup): void {
    for (const g of [...tabs]) if (g !== keep) closeTab(g);
    activate(keep);
}

// ---------------------------------------------------------------- context menus

const KEYS = isMac
    ? {expand: "⇧⌘X", splitV: "⌘D", splitH: "⇧⌘D", newTab: "⌘T", dup: "⇧⌘T", rename: "⌘R", closePane: "⌘W", closeTab: "⌥⌘W",
        copy: "⌘C", paste: "⌘V", all: "⌘A", clear: "⌘K", find: "⌘F"}
    : {expand: "Ctrl+Shift+X", splitV: "Ctrl+Shift+E", splitH: "Ctrl+Shift+O", newTab: "Ctrl+Shift+T", dup: "Ctrl+Shift+D", rename: "Ctrl+Shift+R",
        closePane: "Ctrl+Shift+W", closeTab: "Ctrl+Shift+Alt+W", copy: "Ctrl+Shift+C", paste: "Ctrl+Shift+V",
        all: "Ctrl+Shift+A", clear: "Ctrl+Shift+K", find: "Ctrl+Shift+F"};

/**
 * Split items. From another tab's menu they bring that tab beside the current one; from the
 * current tab or a terminal they bring in the next tab. Once the current tab has a
 * direction, the other one is greyed out. Expand undoes it.
 */
function splitItems(source?: TabGroup): MenuItem[] {
    const target = current;
    const from = source && source !== target ? source : target ? neighbour(target) : undefined;
    const none = !target || !from ? "There is no other tab to put beside this one." : undefined;
    const locked = (d: Dir) =>
        none ?? (target?.dir && target.dir !== d ? `This tab is split ${target.dir === "v" ? "vertically" : "horizontally"}: tabs you add follow that direction.` : undefined);
    const name = from ? ` with ${label(info((from.focus ?? from.panes[0])?.id ?? ""))}` : "";
    return [
        {label: `Split Vertically${name}`, shortcut: source && source !== target ? undefined : KEYS.splitV, disabled: !!locked("v"), hint: locked("v"), run: () => split("v", from)},
        {label: `Split Horizontally${name}`, shortcut: source && source !== target ? undefined : KEYS.splitH, disabled: !!locked("h"), hint: locked("h"), run: () => split("h", from)},
        {label: "Expand", shortcut: KEYS.expand, disabled: !target || target.panes.length < 2, hint: "Put every pane of this tab back into its own tab", run: () => expand(target)},
    ];
}

const refocus = () => !colorsEl && active?.term.focus();

function tabMenu(group: TabGroup, x: number, y: number): void {
    const i = tabs.indexOf(group);
    const focus = group.focus ?? group.panes[0];
    showMenu(x, y, [
        ...splitItems(group),
        "-",
        {label: "New Tab", shortcut: KEYS.newTab, run: () => newTab()},
        {label: "Duplicate Tab", shortcut: KEYS.dup, run: () => newTab(info(focus?.id ?? "")?.cwd ?? "")},
        {label: "Rename…", shortcut: KEYS.rename, run: () => focus && startRename(focus.id)},
        {label: group.panes.length > 1 ? "Colours of This Pane…" : "Colours…", run: () => openColors(focus)},
        "-",
        {label: "Move Tab Left", disabled: i <= 0, run: () => moveTab(group, -1)},
        {label: "Move Tab Right", disabled: i >= tabs.length - 1, run: () => moveTab(group, 1)},
        "-",
        ...(group.panes.length > 1 ? [{label: "Close Pane", shortcut: KEYS.closePane, run: () => closePane(focus)}] : []),
        {label: "Detach Tab (Keep Running)", run: () => [...group.panes].forEach((p) => closePane(p, "detach"))},
        {label: "Close Other Tabs", disabled: tabs.length < 2, run: () => closeOtherTabs(group)},
        {label: group.panes.length > 1 ? `Close Tab (${group.panes.length} panes)` : "Close Tab", shortcut: KEYS.closeTab, danger: true, run: () => closeTab(group)},
    ], refocus);
}

function paneMenu(pane: Tab, x: number, y: number): void {
    const group = groupOf(pane);
    if (!group) return;
    showMenu(x, y, [
        {label: "Copy", shortcut: KEYS.copy, disabled: !pane.term.hasSelection(), run: copy},
        {label: "Paste", shortcut: KEYS.paste, run: paste},
        {label: "Select All", shortcut: KEYS.all, run: () => pane.term.selectAll()},
        {label: "Clear Buffer", shortcut: KEYS.clear, run: () => pane.term.clear()},
        "-",
        ...splitItems(),
        ...(group.panes.length > 1 ? [{label: "Move to New Tab", run: () => detach(pane)}] : []),
        "-",
        {label: "Find…", shortcut: KEYS.find, run: openFind},
        {label: "Rename…", shortcut: KEYS.rename, run: () => startRename(pane.id)},
        {label: "Colours…", run: () => openColors(pane)},
        "-",
        {label: "Detach (Keep Running)", hint: "Hide it from this window; it keeps running. Get it back from the sidebar or with `ivpt a`.", run: () => closePane(pane, "detach")},
        {label: group.panes.length > 1 ? "Close Pane" : "Close Tab", shortcut: KEYS.closePane, danger: true, run: () => closePane(pane)},
    ], refocus);
}

function cyclePane(delta: number): void {
    if (!current || !active || current.panes.length < 2) return;
    const n = current.panes.length;
    focusPane(current.panes[(current.panes.indexOf(active) + delta + n) % n]);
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

function render(): void {
    // Tab bar
    tabsEl.replaceChildren(
        ...tabs.map((g, i) => {
            const focus = g.focus ?? g.panes[0];
            const busy = g !== current && g.panes.some((p) => p.activity || p.bell);
            const el = document.createElement("div");
            el.className = "tab" + (g === current ? " active" : "") + (busy ? " activity" : "");
            el.setAttribute("role", "tab");
            const count = g.panes.length > 1 ? `<span class="panes" title="${g.panes.length} panes">${g.dir === "h" ? "☰" : "◫"}${g.panes.length}</span>` : "";
            el.innerHTML = `<span class="label"></span>${count}${i < 9 ? `<span class="index">${isMac ? "⌘" : "Alt+"}${i + 1}</span>` : ""}<button class="icon-btn small close" title="Close tab">${closeIcon}</button>`;
            el.querySelector(".label")!.textContent = label(info(focus?.id ?? ""));
            el.onmousedown = (e) => {
                if (e.button === 1) closeTab(g);
                else if (!(e.target as Element).closest(".close")) activate(g);
            };
            el.ondblclick = () => focus && startRename(focus.id);
            el.oncontextmenu = (e) => {
                e.preventDefault();
                tabMenu(g, e.clientX, e.clientY);
            };
            el.querySelector<HTMLButtonElement>(".close")!.onclick = () => closeTab(g);
            return el;
        }),
    );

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

    const n = sessions.length;
    $("session-count").textContent = `${n} session${n === 1 ? "" : "s"}`;

    void Window.SetTitle(active ? `${label(info(active.id))} — ivpterm` : "ivpterm");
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

    if (renaming === id) {
        const input = document.createElement("input");
        input.className = "rename-input";
        input.value = s?.name || s?.title || "";
        input.onkeydown = (e) => {
            if (e.key === "Enter") finishRename(id, input.value);
            if (e.key === "Escape") finishRename(id, null);
            e.stopPropagation();
        };
        input.onblur = () => finishRename(id, input.value);
        title.appendChild(input);
        queueMicrotask(() => input.select());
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
    li.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        sessionMenu(id, tab, background, e.clientX, e.clientY);
    };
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
        const group = groupOf(tab);
        items = [
            {label: "Show", run: () => focusPane(tab)},
            {label: "Rename…", shortcut: KEYS.rename, run: () => startRename(id)},
            {label: "Colours…", run: () => openColors(tab)},
            "-",
            ...(group && group !== current ? splitItems(group).filter((i) => i === "-" || !(i.label === "Expand" && i.disabled)) : []),
            ...(group && group.panes.length > 1 ? [{label: "Move to New Tab", run: () => detach(tab)}] : []),
            "-",
            {label: "Detach (Keep Running)", hint: "Hide it from this window; it keeps running. Get it back from the sidebar or with `ivpt a`.", run: () => closePane(tab, "detach")},
            close,
        ];
    } else if (background) {
        items = [
            {label: "Open in New Tab", run: () => s && newTab("", s)},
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

function startRename(id: string): void {
    if (!id) return;
    if (!prefs.sidebarVisible) toggleSidebar();
    renaming = id;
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

function updatePrefs(patch: Partial<typeof prefs>): void {
    prefs = {...prefs, ...patch};
    savePrefs(prefs);
    applyLook();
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
    $("settings-open").onclick = openSettings;
    $("settings-close").onclick = closeSettings;
    $("settings-done").onclick = closeSettings;
    $("settings-reset").onclick = () => updatePrefs({
        fontSize: defaults.fontSize, fontFamily: defaults.fontFamily,
        customFont: defaults.customFont, scheme: defaults.scheme,
        fgColor: defaults.fgColor, crt: defaults.crt, mono: defaults.mono,
    });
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
    "close-tab": () => closeTab(current),
    "close-pane": () => closePane(active ?? undefined),
    "detach-pane": () => closePane(active ?? undefined, "detach"),
    "split-vertical": () => split("v"),
    "split-horizontal": () => split("h"),
    "expand": () => expand(current),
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
for (let i = 1; i <= 9; i++) actions[`select-tab-${i}`] = () => activate(i === 9 ? tabs[tabs.length - 1] : tabs[i - 1]);

// ---------------------------------------------------------------- boot

async function boot(): Promise<void> {
    if (isMac) appEl.classList.add("is-mac");
    applyLook();
    applySidebar();
    setupResizer();
    setupSettings();

    // Settings changed in another window: follow along.
    window.addEventListener("storage", (e) => {
        if (e.key !== PREFS_KEY) return;
        prefs = loadPrefs();
        applySidebar();
        applyLook();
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
        if (!current?.panes.includes(tab) && !tab.activity && Date.now() > (quietUntil.get(tab) ?? 0)) {
            tab.activity = true;
            render();
        }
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

    $("sidebar-toggle").onclick = toggleSidebar;
    $("sidebar-new").onclick = () => newTab();
    $("tab-new").onclick = () => newTab();
    $("tabbar").ondblclick = (e) => {
        if (e.target === e.currentTarget || (e.target as Element).classList.contains("tabbar-fill")) void newTab();
    };
    $("find-next").onclick = () => find();
    $("find-prev").onclick = () => find(true);
    $("find-close").onclick = closeFind;
    findInput.onkeydown = (e) => {
        if (e.key === "Enter") find(e.shiftKey);
        if (e.key === "Escape") closeFind();
    };

    new ResizeObserver(() => current?.panes.forEach((p) => p.refit())).observe(terminalsEl);

    sessions = ((await API.List()) ?? []) as SessionInfo[];
    // Sessions still running from before (the app was quit or its windows closed):
    // show them again as tabs. Otherwise start a fresh shell.
    const running = ((await API.ClaimRunning(windowName)) ?? []) as SessionInfo[];
    if (running.length === 0) await newTab();
    for (const s of running) await newTab("", s);
    if (running.length > 0) activate(tabs[0]);
}

void boot();
