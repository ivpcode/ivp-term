/** Mirrors session.Info in internal/session/manager.go. */
export interface SessionInfo {
    id: string;
    window: string;
    title: string;
    name: string;
    defaultName: string;
    cwd: string;
    /** "user@host" while ssh/mosh runs in the foreground, else "". */
    remote: string;
    /** The ssh command line of that connection (options and destination, no remote command). */
    remoteCmd?: string[];
    shell: string;
    pid: number;
    running: boolean;
    exitCode: number;
    createdAt: string;
    colors: {fg: string; bg: string};
    clients: string[]; // "gui" (the app) or "cli" (a terminal, e.g. over SSH)
}

export interface DataEvent { id: string; data: string }
export interface ExitEvent { id: string; code: number }
export interface TargetEvent { window: string; id?: string; action?: string }

export const Events = {
    Data: "pty:data",
    Exit: "pty:exit",
    /** The app was reattached to a session: clear the terminal, its replay follows. */
    Reset: "pty:reset",
    SessionsChanged: "sessions:changed",
    FocusSession: "session:focus",
    MenuAction: "menu:action",
} as const;
