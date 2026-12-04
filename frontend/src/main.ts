import "@xterm/xterm/css/xterm.css";
import "./style.css";
import {Clipboard, Events as WailsEvents, System, Window} from "@wailsio/runtime";
import {TerminalService as API} from "../bindings/github.com/ivpcode/ivp-term";
import {Tab} from "./tab";
import {DEFAULT_FONT_SIZE, loadPrefs, savePrefs} from "./prefs";
import {Events, type DataEvent, type ExitEvent, type SessionInfo, type TargetEvent} from "./types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const appEl = $("app");
const terminalsEl = $("terminals");
const tabsEl = $("tabs");
const listLocal = $<HTMLUListElement>("list-local");
const listRemote = $<HTMLUListElement>("list-remote");
const groupRemote = $("group-remote");
const findbar = $("findbar");
const findInput = $<HTMLInputElement>("find-input");

const isMac = System.IsMac();
const prefs = loadPrefs();
const decoder = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

let windowName = "";
let home = "";
let tabs: Tab[] = [];
let active: Tab | null = null;
let sessions: SessionInfo[] = [];
let renaming: string | null = null;

// PTY output can arrive before Create() resolves with the new id: park it.
let creating = 0;
const early = new Map<string, Uint8Array[]>();

// ---------------------------------------------------------------- tabs

async function newTab(cwd = ""): Promise<void> {
    const tab: Tab = new Tab(terminalsEl, prefs.fontSize, isMac, {
        onInput: (d) => {
            if (tab.exited) return closeTab(tab);
            if (tab.id) void API.Write(tab.id, d);
        },
        onResize: (c, r) => tab.id && void API.Resize(tab.id, c, r),
        onTitle: (t) => tab.id && void API.SetTitle(tab.id, t),
        onCwd: (p) => tab.id && void API.SetCwd(tab.id, p),
        onBell: () => {
            if (tab !== active) {
                tab.bell = true;
                render();
            }
        },
    });
    tabs.push(tab);
    activate(tab);

    creating++;
    try {
        const info = await API.Create(windowName, cwd, tab.term.cols, tab.term.rows);
        tab.id = info.id;
        for (const chunk of early.get(tab.id) ?? []) tab.write(chunk);
    } catch (err) {
        tab.term.write(`\x1b[31mivpterm: could not start shell: ${err}\x1b[0m\r\n`);
        tab.markExited();
    } finally {
        early.clear();
        creating--;
    }
    render();
}

function activate(tab: Tab | undefined): void {
    if (!tab) return;
    if (active && active !== tab) active.hide();
    active = tab;
    tab.show();
    render();
}

function closeTab(tab: Tab | undefined): void {
    if (!tab) return;
    const idx = tabs.indexOf(tab);
    if (idx < 0) return;
    if (tab.id) void API.Close(tab.id);
    tab.dispose();
    tabs.splice(idx, 1);
    if (tabs.length === 0) {
        void Window.Close();
        return;
    }
    if (active === tab) {
        active = null;
        activate(tabs[Math.min(idx, tabs.length - 1)]);
    }
    render();
}

function cycle(delta: number): void {
    if (!active || tabs.length < 2) return;
    const i = (tabs.indexOf(active) + delta + tabs.length) % tabs.length;
    activate(tabs[i]);
}

// ---------------------------------------------------------------- rendering

const info = (id: string) => sessions.find((s) => s.id === id);
const label = (s?: SessionInfo) => (s ? s.name || s.title || "shell" : "starting…");
const shortPath = (p: string) => (home && p.startsWith(home) ? "~" + p.slice(home.length) : p);

const closeIcon = `<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`;

function render(): void {
    // Tab bar
    tabsEl.replaceChildren(
        ...tabs.map((t, i) => {
            const el = document.createElement("div");
            el.className = "tab" + (t === active ? " active" : "") + (t.activity ? " activity" : "");
            el.setAttribute("role", "tab");
            el.innerHTML = `<span class="label"></span>${i < 9 ? `<span class="index">${isMac ? "⌘" : "Alt+"}${i + 1}</span>` : ""}<button class="icon-btn small close" title="Close tab">${closeIcon}</button>`;
            el.querySelector(".label")!.textContent = label(info(t.id));
            el.onmousedown = (e) => {
                if (e.button === 1) closeTab(t);
                else if (!(e.target as Element).closest(".close")) activate(t);
            };
            el.ondblclick = () => startRename(t.id);
            el.querySelector<HTMLButtonElement>(".close")!.onclick = () => closeTab(t);
            return el;
        }),
    );

    // Sidebar: this window, in tab order
    listLocal.replaceChildren(...tabs.map((t) => sessionItem(t.id, t)));

    // Sidebar: every other window
    const remote = sessions.filter((s) => s.window !== windowName);
    groupRemote.hidden = remote.length === 0;
    listRemote.replaceChildren(...remote.map((s) => sessionItem(s.id)));

    const n = sessions.length;
    $("session-count").textContent = `${n} session${n === 1 ? "" : "s"}`;

    void Window.SetTitle(active ? `${label(info(active.id))} — ivpterm` : "ivpterm");
}

function sessionItem(id: string, tab?: Tab): HTMLLIElement {
    const s = info(id);
    const li = document.createElement("li");
    li.className = "session";
    if (tab && tab === active) li.classList.add("active");
    if (tab?.exited || (s && !s.running)) li.classList.add("exited");
    if (tab?.bell) li.classList.add("bell");
    else if (tab?.activity) li.classList.add("activity");

    li.innerHTML = `<span class="dot"></span><span class="title"></span><span class="meta"></span>`;
    const title = li.querySelector<HTMLElement>(".title")!;
    li.querySelector(".meta")!.textContent = s ? `‎${shortPath(s.cwd)}` : "";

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

    if (tab) {
        const btn = document.createElement("button");
        btn.className = "icon-btn small close";
        btn.title = "Close";
        btn.innerHTML = closeIcon;
        btn.onclick = (e) => {
            e.stopPropagation();
            closeTab(tab);
        };
        li.appendChild(btn);
        li.onclick = () => activate(tab);
        li.ondblclick = () => startRename(id);
    } else {
        li.onclick = () => void API.Focus(id);
    }
    return li;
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

function setFontSize(size: number): void {
    prefs.fontSize = Math.max(8, Math.min(32, size));
    savePrefs(prefs);
    tabs.forEach((t) => t.setFontSize(prefs.fontSize));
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
    "close-tab": () => closeTab(active ?? undefined),
    "rename-tab": () => active && startRename(active.id),
    "copy": copy,
    "paste": paste,
    "select-all": () => active?.term.selectAll(),
    "clear": () => active?.term.clear(),
    "find": openFind,
    "find-next": () => find(),
    "toggle-sidebar": toggleSidebar,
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
    applySidebar();
    setupResizer();

    [windowName, home] = await Promise.all([Window.Name(), API.HomeDir()]);
    $("app-version").textContent = "v" + (await API.Version());

    WailsEvents.On(Events.Data, (e) => {
        const {id, data} = e.data as DataEvent;
        const tab = tabs.find((t) => t.id === id);
        if (!tab) {
            if (creating > 0) early.set(id, [...(early.get(id) ?? []), decoder(data)]);
            return;
        }
        tab.write(decoder(data));
        if (tab !== active && !tab.activity) {
            tab.activity = true;
            render();
        }
    });

    WailsEvents.On(Events.Exit, (e) => {
        const {id, code} = e.data as ExitEvent;
        const tab = tabs.find((t) => t.id === id);
        if (!tab) return;
        if (code === 0) closeTab(tab);
        else tab.markExited();
    });

    WailsEvents.On(Events.SessionsChanged, (e) => {
        sessions = (e.data as SessionInfo[]) ?? [];
        render();
    });

    WailsEvents.On(Events.FocusSession, (e) => {
        const t = e.data as TargetEvent;
        if (t.window === windowName) activate(tabs.find((x) => x.id === t.id));
    });

    WailsEvents.On(Events.MenuAction, (e) => {
        const t = e.data as TargetEvent;
        if (t.window === windowName && t.action) void actions[t.action]?.();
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

    new ResizeObserver(() => active?.refit()).observe(terminalsEl);

    sessions = ((await API.List()) ?? []) as SessionInfo[];
    await newTab();
}

void boot();
