# ivpterm — Specification

> Status: **draft v0.1.1** · Last update: 2026-12-04

ivpterm is a cross-platform terminal emulator built because the default macOS
Terminal got boring. It pairs a Go backend that owns real pseudo-terminals with
an [xterm.js](https://xtermjs.org) frontend rendered in a native webview through
[Wails v3](https://v3.wails.io).

---

## 1. Goals

| # | Goal |
|---|------|
| G1 | A fast, good-looking terminal that feels native on macOS, Windows and Linux. |
| G2 | A **collapsible session sidebar** that tracks every shell across every window. |
| G3 | A **complete native menu bar** (windows, tabs, edit, view, window, help) with platform-correct shortcuts. |
| G4 | Multiple windows and multiple tabs per window. |
| G5 | One-click installers on every release: **`.dmg`** (macOS), **`.exe`** (Windows), **`.deb`** (Debian/Ubuntu). |
| G6 | A single Go module, easy to hack on: `wails3 dev` and you're in. |

### Non-goals (for now)

- Being a multiplexer (no detach/attach like tmux — use tmux inside ivpterm).
- SSH client / connection manager (roadmap, see §9).
- Plugin system.

---

## 2. Architecture

```
┌────────────────────────── ivpterm process ──────────────────────────┐
│                                                                     │
│  Go (Wails v3 app)                       Webview (one per window)   │
│  ┌──────────────────────────┐            ┌────────────────────────┐ │
│  │ App                      │  bindings  │ main.ts                │ │
│  │  ├─ native menu          │◄──────────►│  ├─ Sidebar            │ │
│  │  ├─ window lifecycle     │   events   │  ├─ Tab bar            │ │
│  │  └─ TerminalService ─────┼───────────►│  ├─ Find bar           │ │
│  │       └─ session.Manager │            │  └─ Tab × N            │ │
│  │            └─ PTY × N    │            │       └─ xterm.js      │ │
│  └──────────────────────────┘            └────────────────────────┘ │
│              │                                                      │
│      go-pty (Unix PTY / Windows ConPTY)                             │
│              │                                                      │
│        $SHELL / pwsh / cmd                                          │
└─────────────────────────────────────────────────────────────────────┘
```

### 2.1 Backend (Go)

| Package / file | Responsibility |
|---|---|
| `main.go` | Entry point, embeds `frontend/dist`, holds `Version` (set via `-ldflags`). |
| `app.go` | Wails app, window factory, native menu, shortcut mapping, single-instance. |
| `terminalservice.go` | Service bound to the frontend; translates calls/events ↔ `session.Manager`. |
| `internal/session` | PTY lifecycle, shell discovery, environment, cwd lookup, session registry. |

**PTY layer**: [`github.com/aymanbagabas/go-pty`](https://github.com/aymanbagabas/go-pty)
— one API over Unix PTYs and Windows ConPTY.

**Shell selection**

| OS | Shell |
|---|---|
| macOS / Linux | `$SHELL -l` (login shell, so GUI-launched apps get the user's `PATH`). Fallback: `/bin/zsh` (macOS), `/bin/bash` (Linux). |
| Windows | `pwsh.exe` → `powershell.exe` → `%COMSPEC%` |

**Environment** exported to shells: `TERM=xterm-256color`, `COLORTERM=truecolor`,
`TERM_PROGRAM=ivpterm`, `TERM_PROGRAM_VERSION=<version>`. Variables leaked
by a parent terminal (`TERM_SESSION_ID`, …) are stripped.

### 2.2 Frontend (TypeScript + Vite)

| File | Responsibility |
|---|---|
| `src/main.ts` | Window state: tabs, sidebar, find bar, menu-action dispatch, events. |
| `src/tab.ts` | One xterm.js instance + addons, bound to one session id. |
| `src/theme.ts` | Colour themes (default: *Midnight*). |
| `src/prefs.ts` | Persisted UI preferences (`localStorage`). |
| `src/types.ts` | Event names and payload types shared with Go. |

xterm.js addons: `fit`, `search`, `web-links`, `unicode11`, `webgl` (falls back
to the DOM renderer when WebGL is unavailable).

### 2.3 Backend ↔ frontend contract

**Bound methods** (`TerminalService`)

| Method | Description |
|---|---|
| `Create(window, cwd, cols, rows) → SessionInfo` | Spawn a shell for a window. Empty `cwd` = home. |
| `Write(id, data)` | Keyboard input. |
| `Resize(id, cols, rows)` | Propagate terminal size to the PTY. |
| `Close(id)` | Kill the shell and drop the session. |
| `SetTitle(id, title)` / `SetCwd(id, cwd)` | Report OSC 0/2 title and OSC 7 cwd. |
| `Rename(id, name)` | User-defined name (empty = automatic title). |
| `List() → []SessionInfo` | Every session, every window. |
| `Focus(id)` | Raise the owning window and select the session. |
| `NewWindow()` / `Version()` / `HomeDir()` | Misc. |

**Events** (Go → all windows; each window filters by its own name / session ids)

| Event | Payload |
|---|---|
| `pty:data` | `{id, data}` — `data` is base64 (raw bytes may split UTF-8 sequences). |
| `pty:exit` | `{id, code}` |
| `sessions:changed` | `SessionInfo[]` — full registry snapshot. |
| `session:focus` | `{window, id}` |
| `menu:action` | `{window, action}` — menu click routed to the focused window. |

`SessionInfo = {id, window, title, name, cwd, shell, pid, running, exitCode, createdAt}`

---

## 2b. Persistent sessions (daemon)

Since 0.2 the PTYs live in a separate process, `ivpterm daemon`, so sessions outlive
the app and can be reached over SSH.

- **Start/stop.** The first client that finds no daemon runs `<exe> daemon` detached
  (`setsid`, output to `daemon.log`). The daemon exits when it has no session and no
  client for 3 s, or on `ivpt kill-server`.
- **Socket.** `~/Library/Application Support/ivpterm/ivpterm.sock` (macOS),
  `$XDG_RUNTIME_DIR/ivpterm/ivpterm.sock` or `/tmp/ivpterm-<uid>/` (Linux);
  `$IVPTERM_SOCK` overrides. Directory 0700, socket 0600.
- **Protocol** (`internal/ipc`). Frames are `[kind:1][len:4 BE][payload]`. The first frame
  is `hello {mode, protocol, client, id, cols, rows}`.
  - *control* connections send JSON requests (`list, create, kill, rename, title, cwd,
    colors, shutdown`) and receive replies plus `sessions` events on every change.
  - *attach* connections get the session info, then a replay of its last 1 MiB of output,
    then live output; they send input, resize and detach. `exit {code}` ends the stream
    (code −1: the session was killed).
- **Size.** The PTY follows the client that sent input or a resize last. After a replay the
  daemon nudges the size so full-screen programs redraw.
- **Semantics.** Closing a tab/pane kills its session. Closing a window or quitting the app
  detaches. *Detach (Keep Running)* detaches one session. On launch, a window that opens
  while the app shows nothing claims every running session as tabs.
- **CLI.** The same binary handles `ivpt ls | a | new | kill | rename | kill-server |
  version` before Wails starts, so it works without a display (SSH). `ivpt` is a link to
  the app executable. `Ctrl-\` detaches.
- **Start options.** `create` takes `cmd`: the daemon runs `$SHELL -l -c cmd` (PowerShell
  `-Command`, cmd `/c` on Windows) instead of an interactive login shell, and the session
  ends with it. `ivpt a|new` expose it as `-e`, plus `-c dir`, `-d` (start only) and
  `--no-bar`.
- **Status bar.** `ivpt a` gives the session `rows-1`, sets a DECSTBM scroll region above
  the last row and draws a blue bar there (version, session, host, detach key, time),
  repainted every second and right after output that resets the region (`CSI r`, `?1049`,
  `?47`, RIS) or erases the screen. `IVPT_STATUS=off` disables it.
- **Server edition.** `cmd/ivpt` builds the same CLI and daemon without Wails
  (`CGO_ENABLED=0` on Linux; cgo on macOS for live cwd). With no arguments it attaches.
- **Windows.** No daemon yet: the server runs in-process over `net.Pipe`, so sessions end
  with the app.

## 3. Windows & tabs

- The app opens with one window containing one tab.
- **New Window** opens a fresh window with one tab in `$HOME`.
- **New Tab** opens a tab in `$HOME`; **Duplicate Tab** opens one in the current tab's cwd.
- Closing the last tab closes the window. Closing a window kills its shells.
- **Sections.** The terminal area is a tree of *sections*, as in VS Code and Brainy-Dev.
  A section has its own strip of tabs and shows one of them; a split node puts two parts
  side by side (`v`) or one above the other (`h`), with a draggable divider (ratio
  0.15–0.85, double-click for 50/50). Nothing here starts or ends a shell.
  - **Split Vertically / Horizontally** (⌘D / ⇧⌘D, Ctrl+Shift+E / O, tab and terminal
    menus) moves a tab out of its section into a new section on the right / below, half
    and half. *Split to the Left* / *Split Above* do the same on the other side. It needs
    another tab left in the section, and there are at most 4 sections; otherwise the items
    are greyed out with the reason.
    - 2 tabs `[A B]`, split B vertically → `[A] | [B]`, each with its own strip.
    - `[A] | [B C]`, split C horizontally → `[A] | ([B] / [C])`.
  - **Move to the Other / Next Section**, or drag a tab onto another strip (also to reorder).
    A section left without tabs closes and its neighbour takes the room.
  - **Merge Section** gives its tabs to the neighbouring section; **Merge All (Restore)**
    (⇧⌘X / Ctrl+Shift+X) puts every tab back in a single section.
  - **Maximize Section** shows it alone (its strip shows `+N` to restore);
    **Equalize Sizes** gives every section the same room.
  - The current section's active tab is underlined; the other sections are dimmed.
    *Select Next/Previous Section* (⌘] / ⌘[, Ctrl+Shift+PgDn/PgUp) moves between sections,
    next/previous tab stays in the section, ⌘1…⌘9 counts tabs across all sections.
  - The arrangement is saved (session ids, in local storage) and put back when the app
    reopens; sessions that are gone leave their sections out.
- **Per-session colours.** Each session (pane) can override the Settings font colour and
  background, from the terminal or tab menu (*Colours…*), the palette button on its sidebar
  item, or View ▸ Session Colours…. The panel offers *Default* (follow Settings), the phosphor
  presets plus a few more, background presets (black, phosphor green, amber glass, navy,
  graphite, burgundy, deep teal, paper, white) and a free colour picker for each, with a live
  preview and *Reset to defaults*. A custom background with no custom font colour picks a
  readable text colour automatically. Glow, scanlines and monochrome still apply. Colours
  live as long as the session (they are not yet restored on relaunch).
- **Context menus** (right-click, or Ctrl+click on macOS), themed like the app and keyboard
  navigable (↑ ↓ Enter Esc):
  - *Tab*: its name, Split Vertically, Split Horizontally, Split to the Left, Split Above,
    Move to the Other Section, Merge Section, Merge All (Restore), Maximize/Restore Section,
    Equalize Sizes, Rename…, Colours…, Duplicate, Detach (Keep Running), Close Others,
    Close. Right-clicking a tab does not switch to it. Double-click renames in place,
    middle-click closes, `+` opens a tab in that section.
  - *Terminal*: Copy (when there is a selection), Paste, Select All, Clear Buffer, the
    split items, Find…, Rename…, Colours…, Detach, Close.
- On macOS, closing the last window keeps the app running (like Terminal.app);
  clicking the Dock icon opens a new window. On Windows/Linux the app exits.
- On Linux the window is frameless by default: the top tab strips drag it (double-click
  on their empty part toggles maximise), the edges resize it, and minimise/maximise/close
  buttons follow the settings gear. The preference `systemTitleBar` (Settings ▸ *Show the
  system title bar*) restores the desktop's decorations; the GTK menu bar stays either way.
- Shells get a UTF-8 locale: when `LANG`/`LC_*` are missing (always the case for an app
  started from Finder or the Dock) `LANG` is set from the macOS language and region, e.g.
  `it_IT.UTF-8`, so tmux and other tools do not print `_` for accented letters and symbols.
  A locale the user set is never overridden.
- Single instance: launching ivpterm again opens a new window in the running instance.
- A shell that exits with code `0` closes its tab; a non-zero exit keeps the tab
  with a *"Process exited — press any key to close"* hint.
- Tabs show: title (user name › shell title › shell name), the `⌘N`/`Alt+N` hint
  for the first nine tabs, an activity dot for background output, and a close button.
  Middle-click closes a tab; double-click renames it; double-click on empty tab-bar
  space opens a new tab.

## 4. Session sidebar

The left sidebar is the heart of ivpterm.

- **Collapsible**: toggle from *View › Toggle Sidebar*, the tab-bar button, or the
  shortcut. Animated slide; state persisted.
- **Resizable**: drag the edge (180–420 px); width persisted.
- **Sections**
  - *This window* — sessions of the current window, in tab order.
  - *Other windows* — sessions living in other windows; clicking one raises that
    window and selects the tab. Hidden when empty.
- **Each item shows**
  - status dot: green = running, grey = exited, blue = new output in background, amber = bell;
  - title (user name › shell title);
  - working directory (`~`-shortened, truncated from the left so the leaf stays visible);
    while ssh/autossh/mosh is the foreground process (`tcgetpgrp` on the PTY, then its
    argv), `⇄ user@host:dir` instead, the directory taken from OSC 7 or from a
    `user@host: dir` title.
- **Reconnecting a dropped SSH connection.** The daemon also reports the ssh/autossh
  command line (`remoteCmd`: program, options, destination; no remote command). `ivpt a`
  announces itself with a private OSC, `ESC ] 7717 ; ivpt ; <attach|detach|end> ;
  <session> ; <path> BEL` (fields path-escaped), which other terminals ignore. When ssh
  leaves the foreground while an ivpt session was attached through it and never sent
  detach or end, the connection dropped: the app resets the scroll region and clears
  the last row (the remote status bar), shows a bar in the terminal (*Connection to
  user@host · ivpt NAME lost. Reconnecting in Ns… — Reconnect Now · Cancel*) and then
  types, after Ctrl-U, the same ssh command with `-t -o ServerAliveInterval=15 -o
  ServerAliveCountMax=3` and `'<path>' a '<session>'` as remote command. Pauses before
  the attempts: 3, 5, 10, 20, 30, 60 s, then *Could not reconnect — Try Again*. An attempt
  whose ssh is never seen running within 4 s failed; one that runs (perhaps asking for a
  password) is followed until it attaches or ends. Typing during the countdown cancels
  it. Any terminal whose ssh is gone has *Reconnect to user@host* in its menus (with the
  ivpt session when there was one; plain ssh otherwise).
- **Actions**: click = select; double-click = rename inline (Enter saves, Esc cancels,
  empty restores the automatic name). Everything else is in one menu, opened by the ⋯
  button that appears on hover (it floats over the row, so the name keeps the full width)
  or by right-clicking: Show, Rename, Colours, the split items, Detach (Keep Running), Close.
- **Display name**: the user-given name, else the default **`Term-N`**: the lowest
  number not used by a live session (close Term-2, open a tab: it is Term-2 again).
  Renaming to an empty name restores the default. The current folder is always shown
  underneath.
- Footer: total session count and app version.

Working directory source: the backend polls each shell's cwd every second
(`/proc/<pid>/cwd` on Linux, `proc_pidinfo(PROC_PIDVNODEPATHINFO)` on macOS) and
pushes `sessions:changed` when it moves, so the sidebar follows every `cd` with no
shell configuration. OSC 7 is honoured on every platform (the only source on Windows
for now).

## 5. Menu bar

Shortcuts use **⌘** on macOS and **Ctrl+Shift** on Windows/Linux, because plain
`Ctrl+<letter>` belongs to the shell (`^C`, `^W`, `^T`, …).

| Menu | Item | macOS | Windows / Linux |
|---|---|---|---|
| *ivpterm* (macOS only) | About, Services, Hide, Quit… | system | — |
| **Shell** | New Window | ⌘N | Ctrl+Shift+N |
| | New Tab | ⌘T | Ctrl+Shift+T |
| | Duplicate Tab | ⇧⌘T | Ctrl+Shift+D |
| | Arrange Vertically | ⌘D | Ctrl+Shift+E |
| | Arrange Horizontally | ⇧⌘D | Ctrl+Shift+O |
| | Expand (Restore) | ⇧⌘X | Ctrl+Shift+X |
| | Rename Tab… | ⌘R | Ctrl+Shift+R |
| | Close Pane | ⌘W | Ctrl+Shift+W |
| | Close Tab | ⌥⌘W | Ctrl+Shift+Alt+W |
| | Close Window | ⇧⌘W | Alt+F4 |
| | Quit | (app menu) ⌘Q | Ctrl+Shift+Q |
| **Edit** | Copy | ⌘C | Ctrl+Shift+C |
| | Paste | ⌘V | Ctrl+Shift+V |
| | Select All | ⌘A | Ctrl+Shift+A |
| | Clear Buffer | ⌘K | Ctrl+Shift+K |
| | Find… | ⌘F | Ctrl+Shift+F |
| | Find Next | ⌘G | Ctrl+Shift+G |
| **View** | Settings… | ⌘, | Ctrl+, |
| | Toggle Sidebar | ⌘S | Ctrl+Shift+S |
| | Bigger / Smaller / Actual Size | ⌘= / ⌘- / ⌘0 | Ctrl+= / Ctrl+- / Ctrl+0 |
| | Toggle Full Screen | ⌃⌘F | F11 |
| **Window** | Minimise, Zoom | system | system |
| | Show Next / Previous Tab | ⌃Tab / ⌃⇧Tab | Ctrl+Tab / Ctrl+Shift+Tab |
| | Select Next / Previous Pane | ⌘] / ⌘[ | Ctrl+Shift+PgDn / Ctrl+Shift+PgUp |
| | Select Tab 1…9 | ⌘1…⌘9 (⌘9 = last) | Alt+1…Alt+9 |
| | Bring All to Front | system | — |
| **Help** | ivpterm on GitHub, Report an Issue… | | + About |

Menu items that act on a tab are sent to the **focused window** as `menu:action`.

## 6. Terminal behaviour

- xterm.js with 10 000 lines of scrollback, bar cursor, blink, Unicode 11 widths,
  true colour, clickable URLs (opened in the default browser).
- Font: JetBrains Mono → SF Mono → Menlo → Consolas → DejaVu Sans Mono; size 8–32, default 13.
- **Option key on macOS is *not* Meta** by default so that non-US layouts can type
  `@ # [ ] { }`. (Configurable in a future settings panel.)
- Copy/paste go through the native clipboard via the Wails runtime and also work in
  text inputs (rename, find).
- Find bar: incremental search with match highlighting, Enter / Shift+Enter, Esc to close.

## 6b. Settings

Opened from the ⚙ button at the right end of the tab bar or *View › Settings…*.
A modal dialog; every change applies live to all tabs and all windows and is
persisted (`localStorage`, synced across windows via the `storage` event).

| Setting | Values | Default |
|---|---|---|
| Font | System monospace, VT323 (bundled 80s terminal font), SF Mono, Menlo, Monaco, JetBrains Mono, Fira Code, Cascadia Code, Consolas, DejaVu Sans Mono, Courier New, Custom… (free text) | System monospace |
| Font size | 8–32 px (slider; also ⌘= / ⌘- / ⌘0) | 13 |
| Font colour | Default (from the scheme), phosphor presets — Green (P1), Amber (P3), White (P4), Mint (P31), Orange, Ice — or any colour from the picker | Default |
| Phosphor glow and scanlines | Glow in the font colour on the terminal text, plus scanlines and vignette | Off |
| Monochrome | Every ANSI colour becomes a brightness level of the font colour | Off |
| Colour scheme | Midnight, Solarized Dark, Solarized Light, Gruvbox Dark, Nord, Paper | Midnight |

**Phosphor look.** The retro feel is a property of the terminal *text*, never of the
window: the colour scheme keeps styling the sidebar, tabs and dialogs. A phosphor
preset only sets the font colour (and cursor). *Phosphor glow* makes the terminal
canvas transparent over the scheme background and adds a drop-shadow in the font
colour, so the glow follows the glyphs, plus a scanline and vignette overlay.
*Monochrome* maps the 16 ANSI colours to brightness levels of the font colour, as on
a single-colour CRT. Users of the 0.1.2 whole-window retro skins are migrated to the
default scheme with the matching font colour.

A colour scheme sets both the 16 ANSI colours of the terminal and the window chrome
(sidebar, tab bar, dialogs), so light schemes give a fully light window. A live
preview shows the selected font, size and colours. *Reset to defaults* restores the
settings above. Esc, *Done* or a click outside closes the dialog.

## 7. Visual design

Dark, quiet, content-first. Default palette *Midnight*:

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0e1016` | terminal background |
| `--bg-sidebar` | `#14171f` @ 92 % | sidebar (translucent on macOS) |
| `--fg` | `#d7dae0` | text |
| `--fg-dim` | `#7d8492` | secondary text |
| `--accent` | `#7aa2ff` | selection, active, activity |
| `--ok` / `--warn` / `--err` | `#7ee2a8` / `#ffcb6b` / `#ff6b7a` | status |

macOS uses a hidden-inset title bar. The traffic lights float in the top-left corner,
so a 78 px gutter is reserved there: in the sidebar header when the sidebar is open,
in the tab bar when it is collapsed. Both bars are 40 px tall and draggable.

## 8. Packaging & releases

| Platform | Artifact | Built on | Notes |
|---|---|---|---|
| macOS | `ivpterm-<ver>-macos-universal.dmg` | `macos-latest` | Universal (arm64 + amd64), ad-hoc signed. Notarisation when secrets are configured. |
| Windows | `ivpterm-<ver>-windows-amd64-setup.exe` | `windows-latest` | NSIS installer, bundles the WebView2 bootstrapper. |
| Linux | `ivpterm_<ver>_amd64.deb` | `ubuntu-24.04` | Depends on `libgtk-4-1`, `libwebkitgtk-6.0-4` (Ubuntu 24.04+, Debian 13+). |

Pushing a tag `vX.Y.Z` runs `.github/workflows/release.yml`, which stamps the
version into `build/config.yml` and the binary (`-X main.Version`), builds the three
installers and attaches them, plus SHA-256 checksums, to a GitHub Release.
`ci.yml` builds every push / PR on all three OSes.

## 9. Roadmap

| Milestone | Scope |
|---|---|
| **0.1** (this) | PTY sessions, tabs, windows, sidebar, full menus, find, zoom, installers. |
| 0.1.1 | Settings dialog (font, size, colour schemes), rename button, live cwd on macOS, traffic-light fix. |
| 0.2 | More settings (Option-as-Meta, shell, cursor, close-on-exit), config file `~/.config/ivpterm/config.toml`. |
| 0.3 | Themes (light, Solarized, user themes), drag-to-reorder tabs, drag a tab to another window. |
| 0.4 | ~~Split panes~~ (shipped in 0.1.6). Native cwd lookup on Windows. |
| 0.5 | ~~Sessions that survive the app + SSH attach~~ (shipped in 0.2.0). Layout restore, shell integration scripts (OSC 7/133, command status in sidebar). |
| later | SSH profiles, command palette, quick-terminal hotkey window, auto-update. |

## 10. Acceptance criteria for 0.1

1. Launching the app shows a window with a working login shell in `$HOME`.
2. ⌘T / Ctrl+Shift+T opens a tab; ⌘N / Ctrl+Shift+N opens a window; each appears in every window's sidebar.
3. Clicking a session in *Other windows* focuses the right window and tab.
4. `exit` closes the tab; closing the last tab closes the window.
5. Resizing the window resizes the PTY (`tput cols` changes).
6. `vim`, `htop`, `less` render correctly; UTF-8 and emoji are intact.
7. Sidebar toggles, resizes and remembers its state across launches.
8. A `vX.Y.Z` tag produces `.dmg`, `.exe` and `.deb` on the Release page.
