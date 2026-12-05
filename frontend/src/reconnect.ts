// Reconnecting an ssh connection that drops while `ivpt a` is attached on the other
// side. `ivpt a` announces itself (OSC 7717: attach / detach / end); the daemon reports
// the ssh command line running in the foreground. If ssh goes away while an ivpt
// session was attached and never said detach or end, the connection dropped: the
// same ssh command is typed again, with `ivpt a <session>` as remote command, after a
// short countdown the user can cancel, retrying with growing pauses.

import type {Tab} from "./tab";
import type {SessionInfo} from "./types";

/** What we know about the connection of one terminal. */
interface Link {
    /** ssh, its options and the destination, last. */
    cmd?: string[];
    remote?: string;
    /** The ivpt session attached on the other side, and that ivpt's path there. */
    session?: string;
    path?: string;
    sessionAt: number;
    /** It detached or ended on purpose: nothing to reconnect. */
    clean: boolean;
    /** ssh was running at the last update. */
    up: boolean;
    attempts: number;
    timer?: number;
    /** A reconnect command was typed and has not attached yet. */
    trying: boolean;
    /** That ssh was seen running. */
    seen: boolean;
    bar?: HTMLElement;
}

const DELAYS = [3, 5, 10, 20, 30, 60]; // seconds before each attempt
const KEEPALIVE = ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];

const links = new WeakMap<Tab, Link>();

function link(pane: Tab): Link {
    let l = links.get(pane);
    if (!l) links.set(pane, (l = {sessionAt: 0, clean: false, up: false, attempts: 0, trying: false, seen: false}));
    return l;
}

/** POSIX single quotes: also fine for zsh, fish and PowerShell. */
const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command that reconnects: the same ssh, a tty, keepalives, then `ivpt a`. */
export function reconnectCommand(l: {cmd?: string[]; session?: string; path?: string}): string | null {
    if (!l.cmd || l.cmd.length < 2) return null;
    const dest = l.cmd[l.cmd.length - 1];
    const args = [...l.cmd.slice(0, -1), ...(l.session ? ["-t", ...KEEPALIVE] : [])];
    const parts = args.map(quote);
    // A destination that looks like an option needs "--" in front of it.
    parts.push(...(dest.startsWith("-") ? ["--", quote(dest)] : [quote(dest)]));
    if (l.session) {
        const ivpt = l.path && l.path.startsWith("/") ? l.path : "ivpt";
        parts.push(quote(`${quote(ivpt)} a ${quote(l.session)}`));
    }
    return parts.join(" ");
}

export interface Reconnect {
    /** OSC 7717 from the terminal. */
    ivpt(pane: Tab, event: string, session: string, path: string): void;
    /** The daemon's view of the session changed. */
    update(pane: Tab, info: SessionInfo | undefined): void;
    /** The user typed: a pending countdown stops. */
    typed(pane: Tab): void;
    /** Menu item for a terminal whose ssh is not running, or null. */
    menuItem(pane: Tab): {label: string; hint: string; run: () => void} | null;
    forget(pane: Tab): void;
}

export function setupReconnect(write: (pane: Tab, data: string) => void): Reconnect {
    function hide(l: Link): void {
        if (l.timer) clearTimeout(l.timer);
        l.timer = undefined;
        l.bar?.remove();
        l.bar = undefined;
    }

    function stop(l: Link): void {
        hide(l);
        l.trying = false;
        l.attempts = 0;
    }

    function bar(pane: Tab, l: Link, text: string, buttons: [string, () => void][]): void {
        if (!l.bar) {
            l.bar = document.createElement("div");
            l.bar.className = "reconnect";
            l.bar.addEventListener("mousedown", (e) => e.stopPropagation());
            pane.el.appendChild(l.bar);
        }
        const msg = document.createElement("span");
        msg.textContent = text;
        l.bar.replaceChildren(
            msg,
            ...buttons.map(([label, run]) => {
                const b = document.createElement("button");
                b.textContent = label;
                b.onclick = () => {
                    run();
                    pane.term.focus();
                };
                return b;
            }),
        );
    }

    /** Counts down to the next attempt, or gives up after the last one. */
    function schedule(pane: Tab, l: Link): void {
        hide(l);
        l.trying = false;
        const what = `${l.remote}${l.session ? ` · ivpt ${l.session}` : ""}`;
        if (l.attempts >= DELAYS.length) {
            bar(pane, l, `Could not reconnect to ${what}.`, [["Try Again", () => attempt(pane, l, true)], ["Dismiss", () => stop(l)]]);
            return;
        }
        let left = DELAYS[l.attempts];
        const tick = () => {
            if (left <= 0) return attempt(pane, l);
            bar(pane, l, `Connection to ${what} lost. Reconnecting in ${left}s…`, [
                ["Reconnect Now", () => attempt(pane, l)],
                ["Cancel", () => stop(l)],
            ]);
            left--;
            l.timer = window.setTimeout(tick, 1000);
        };
        tick();
    }

    function attempt(pane: Tab, l: Link, fresh = false): void {
        const cmd = reconnectCommand(l);
        if (!cmd || pane.exited) return stop(l);
        hide(l);
        if (fresh) l.attempts = 0;
        l.attempts++;
        l.trying = true;
        l.seen = false;
        // Ctrl-U: an empty command line, then the command, visible like any other.
        write(pane, "\x15" + cmd + "\r");
        bar(pane, l, `Reconnecting to ${l.remote}…`, [["Cancel", () => stop(l)]]);
        // An ssh that fails at once (no network, unknown host) is gone before the daemon
        // sees it. One that is seen running (maybe asking for a password) is followed by
        // update(): it attaches, or it ends and the next attempt is scheduled.
        l.timer = window.setTimeout(() => {
            if (l.trying && !l.seen) schedule(pane, l);
        }, 4000);
    }

    return {
        ivpt(pane, event, session, path) {
            const l = link(pane);
            if (event === "attach") {
                l.session = session;
                l.path = path;
                l.sessionAt = Date.now();
                l.clean = false;
                if (l.trying || l.bar) stop(l);
            } else if (event === "detach" || event === "end") {
                l.clean = true;
            }
        },

        update(pane, info) {
            const l = link(pane);
            const up = !!info?.remote && !!info.remoteCmd?.length;
            if (up) {
                // A new connection: forget the ivpt session of an earlier one, unless it
                // was just announced (it arrives before the daemon notices ssh).
                if (!l.up && !l.trying && Date.now() - l.sessionAt > 5000) {
                    l.session = l.path = undefined;
                    l.clean = false;
                }
                l.cmd = info!.remoteCmd;
                l.remote = info!.remote;
                if (l.trying) {
                    l.seen = true;
                    hide(l);
                }
            } else if (l.up) {
                // ssh is gone. On purpose, or the connection dropped?
                if (l.trying || (l.session && !l.clean)) {
                    // ivpt on the other side never restored the screen: give back the
                    // last row (its status bar) and the full scrolling region.
                    if (!l.trying) pane.term.write("\x1b[r\x1b7\x1b[999;1H\x1b[2K\x1b8");
                    schedule(pane, l);
                }
            }
            l.up = up;
        },

        typed(pane) {
            const l = links.get(pane);
            if (l?.timer && !l.trying) stop(l);
        },

        menuItem(pane) {
            const l = links.get(pane);
            if (!l || l.up || !l.cmd) return null;
            return {
                label: `Reconnect to ${l.remote}${l.session ? ` (ivpt ${l.session})` : ""}`,
                hint: reconnectCommand(l) ?? "",
                run: () => attempt(pane, l, true),
            };
        },

        forget(pane) {
            const l = links.get(pane);
            if (l) stop(l);
            links.delete(pane);
        },
    };
}
