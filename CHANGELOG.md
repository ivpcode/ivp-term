# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.10] - 2026-12-16

### Changed
- Linux: the system title bar is back by default; with the menu bar on top, a window
  without it was awkward to move. Hiding it is now an option: Settings ▸ *Hide the
  system title bar*.

## [0.8.9] - 2026-12-16

### Changed
- Linux: windows have no system title bar. The top tab strips drag the window,
  double-clicking their empty part maximises it, the edges resize it, and minimise,
  maximise and close sit at the right end of the strip. Settings ▸ *Show the system
  title bar* brings the desktop's bar back.

## [0.8.8] - 2026-12-16

### Fixed
- Linux: accented letters (è, à, ù…) typed through the system input method came out
  repeated, with earlier letters and spaces. WebKitGTK delivers a composed letter as a
  229 keydown, an input and a compositionend with no compositionstart; xterm.js sent it
  twice and then a DEL. Such a direct input is now sent once (fix ported from
  Brainy-Dev); real IME compositions and dead keys are left to xterm.js.

## [0.8.7] - 2026-12-16

### Fixed
- Linux: the dock (Ubuntu's left bar) showed a generic grey icon. The window's id was
  Wails' default `org.wails.ivpterm` and matched no menu entry: the app is now
  `com.ivpcode.ivpterm`, with a matching `com.ivpcode.ivpterm.desktop`
  (`StartupWMClass` too, for X11). The icon is installed at 48–512 px.

## [0.8.6] - 2026-12-16

### Fixed
- Linux: the app crashed before opening a window on Ubuntu 23.10+ ("bwrap: setting up
  uid map: Permission denied", "Failed to fully launch dbus-proxy"). AppArmor there
  forbids unprivileged user namespaces to programs without a profile, and WebKitGTK's
  sandbox needs them. The `.deb` now installs an AppArmor profile for ivpterm that
  allows them (only where AppArmor 4 restricts them; removed with the package). A binary
  started without the profile runs WebKit unsandboxed instead of crashing: it only
  shows ivpterm's own page.

## [0.8.5] - 2026-12-05

### Fixed
- macOS: right-click and Ctrl+click on the tabs at the top now open their menu. The
  page runs under the hidden-inset title bar and toolbar band, where AppKit keeps those
  clicks for itself (plain clicks pass); a native event monitor now hands them to the
  web view in that band only. The fixes tried in 0.8.3 and 0.8.4 aimed at the wrong cause.

## [0.8.4] - 2026-12-05

### Fixed
- macOS: Ctrl+click opens the menu of tabs, sidebar entries and terminals. WKWebView
  did not send a contextmenu event for it (not on a draggable tab at least), so the
  app now opens the menu on the Ctrl+mouse-down itself.

## [0.8.3] - 2026-12-05

### Fixed
- macOS: Ctrl+click on a tab at the top opens its menu. The window's invisible native
  title bar took every left click in the top 38 px for a window drag, so the click never
  reached the tab; the window now drags from the empty parts of the tab strips and the
  sidebar header only.

## [0.8.2] - 2026-12-05

### Changed
- No ⋯ button on the tabs at the top: it took room from the name. The tab menu opens with
  a right-click, or Ctrl+click on macOS (which no longer switches tab first).

## [0.8.1] - 2026-12-05

### Added
- A ⋯ button on the tabs at the top to open their menu (removed again in 0.8.2).

## [0.8.0] - 2026-12-05

### Added
- **Automatic reconnect** when an SSH connection drops while `ivpt a <session>` is
  attached on the other side: the app shows a bar with a countdown (Reconnect Now,
  Cancel) and types the same ssh command again (same options, plus `-t` and keepalives)
  with `ivpt a <session>`, retrying after 3, 5, 10, 20, 30 and 60 s. A detach (`Ctrl-\`)
  or a session that ended never triggers it, and typing cancels the countdown.
- *Reconnect to user@host* in the tab and terminal menus of any terminal whose ssh ended.
- `ivpt a` announces attach / detach / end to the terminal around it (private OSC 7717),
  and the daemon reports the ssh command line of a connection (`remoteCmd` in `ivpt ls -j`).

### Fixed
- After a dropped connection the remote status bar and scroll region no longer stay on screen.

## [0.7.0] - 2026-12-05

### Changed
- **Sections with their own tabs** replace Arrange. The terminal area is a tree of
  sections, each with its own tab strip; Split Vertically / Horizontally move the tab into
  a new section on the right / below, so two terminals split vertically sit side by side,
  each under its own tabs. At most 4 sections; splitting needs another tab left behind.
- Every tab has a context menu: Split Vertically / Horizontally / to the Left / Above,
  Move to the Other Section, Merge Section, Merge All (Restore), Maximize / Restore Section,
  Equalize Sizes, Rename…, Colours…, Duplicate, Detach (Keep Running), Close Others, Close.
- Tabs can be dragged onto another section's strip, or within their own to reorder.
- Rename works in place in the tab (double-click) as well as in the sidebar.
- Shell menu: Split Vertically, Split Horizontally, Merge Section, Merge All (Restore),
  Maximize Section, Equalize Sizes; Close Tab (⌘W / Ctrl+Shift+W) closes the focused tab.
  Window ▸ Select Next/Previous Section.

### Added
- The arrangement of sections and tabs is saved and restored when the app reopens.

### Fixed
- A re-attached session's replayed screen no longer marks its tab as active.

## [0.6.0] - 2026-12-05

### Added
- `ivpt a` / `ivpt new` options, applied when the session is started:
  - `-e "command"`: run a command instead of a plain shell, through the login shell (so it
    gets the profile's PATH and is never written to the shell history). The session ends
    when the command does. Shown as `command` in `ivpt ls -j`.
  - `-c dir`: the folder to start in (default: the current one).
  - `-d`: start (or find) the session in the background without attaching; prints its name.
  - `--no-bar`: no status bar (same as `IVPT_STATUS=off`).
- A new session attached from a terminal starts one row shorter when the bar is on, so
  programs size themselves right from the first frame.

### Notes
- `-e` needs the daemon from 0.6.0: an older one still running says so and suggests
  `ivpt kill-server`.

## [0.5.0] - 2026-12-05

### Added
- **Status bar for `ivpt a`**: while attached from a terminal, a blue bar on the last row
  shows `ivpt <version> │ <session> │ <host>` on the left and `Ctrl-\ detach │ <time>` on
  the right, so it is always clear you are inside a session (and on which machine). The
  session gets one row less and a scroll region keeps its output above the bar; the bar is
  redrawn at once when a program resets the region or clears the screen. It disappears on
  detach. Set `IVPT_STATUS=off` to hide it.

## [0.4.2] - 2026-12-05

### Changed
- `ivpt a NAME` starts a session called NAME when none exists (like `tmux new -A`), so
  one command both creates and resumes it. A number or `Term-N` that does not exist is
  still an error.

## [0.4.1] - 2026-12-05

### Fixed
- **Terminals froze under fast output** (a TUI like Claude Code over ssh, a long `for`
  loop…): the daemon queued output chunk by chunk and dropped the app after 512 pending
  chunks, leaving its terminal silent. Output is now merged into one backlog sent in large
  frames; only a client 8 MiB behind is dropped.
- When the app is dropped anyway (or the daemon restarts), it reattaches by itself: the
  terminal is cleared and the session's recent output replayed, instead of staying frozen.

## [0.4.0] - 2026-12-05

### Changed
- **Split is now Arrange**: Arrange Vertically puts a terminal in a full-height column on
  the right of *everything* the tab shows, Arrange Horizontally in a full-width row at the
  bottom. Layouts are a tree, so the two can be mixed (e.g. two terminals side by side with
  a third below both); the one-direction-per-tab lock is gone.
- The tab menu is down to the essentials: the tab's sessions, Arrange Vertically,
  Arrange Horizontally, Expand (Restore), Close. Right-clicking a tab no longer switches to
  it, so it is arranged next to what you are looking at.
- Expand (Restore) gives the terminals back their tabs in the order they were opened.

## [0.3.0] - 2026-12-05

### Added
- **Server edition**: `ivpt` as a standalone, static command-line binary with the session
  daemon and no GUI libraries, for machines reached over SSH. Released as
  `ivpt-<ver>-linux-amd64.tar.gz`, `…-linux-arm64.tar.gz` and `…-macos-universal.tar.gz`.
  `ivpt` with no arguments attaches (or starts a session).
- The app's own `ivpt` link also attaches when run with no arguments, instead of trying to
  open a window (useful over SSH).

### Changed
- The command-line code moved to `internal/cli`, shared by the app and `cmd/ivpt`.

## [0.2.2] - 2026-12-05

### Added
- **Remote location in the sidebar**: while `ssh` (or `autossh`, `mosh`) runs in a
  session, its entry shows `⇄ user@host:~/dir` instead of the local folder. The host comes
  from the foreground process's command line; the remote folder from the title the remote
  shell sets (`user@host: ~/dir`, the default on most Linux servers) or from OSC 7.
  `ivpt ls` shows it too.
- Help ▸ *Install Command Line Tool…* on Linux as well (`/usr/local/bin/ivpt` through
  pkexec, else `~/.local/bin/ivpt`).

### Fixed
- The `.deb` did not include the `ivpt` command: the release build regenerated the
  package config and dropped the link.

## [0.2.1] - 2026-12-05

### Changed
- Sidebar entries have a single **⋯** button (shown on hover) instead of four icons, so
  session names get the full width. It opens the same menu as right-clicking the entry:
  Show, Rename, Colours, Split with…, Detach (Keep Running), Close Session. Background
  and other-window sessions get their own short menu.

## [0.2.0] - 2026-12-05

### Added
- **Persistent sessions**: shells now run in a small background daemon (`ivpterm daemon`,
  started on demand) instead of inside the app. Quitting the app or closing a window
  leaves them running; reopening the app shows them again as tabs, with their recent
  output (1 MiB per session) replayed. Their names and colours are kept too.
- **`ivpt` command** to use the same sessions from any terminal, SSH included:
  `ivpt ls`, `ivpt a [session]`, `ivpt new [name]`, `ivpt kill`, `ivpt rename`,
  `ivpt kill-server`. `Ctrl-\` detaches. On macOS, Help ▸ *Install Command Line Tool…*
  links it into `/usr/local/bin`; the `.deb` installs it.
- **Detach (Keep Running)** in the Shell menu, the tab menu and the terminal menu: hides a
  session without ending it.
- Sidebar group **Running in background** lists sessions no window shows; click one to
  open it in a tab. Sessions attached from a terminal are marked with a ring.

### Changed
- Closing a tab or pane still ends its shell; closing a window or quitting detaches.
- Windows: sessions still end with the app (no daemon there yet).

### Fixed
- A shell that exited was not always noticed (the PTY's other end stayed open).


## [0.1.9] - 2026-12-05

### Changed
- **Splits no longer start new shells**: Split Vertically / Horizontally put an existing
  tab beside the current one (the next tab from the menu bar, or the tab you right-clicked).
  The first split still fixes the direction.
- Recoloured sessions are no longer marked with a colour bar in the sidebar and tab bar.

### Added
- **Expand** (⇧⌘X, Ctrl+Shift+X): puts every pane of a split back into its own tab, in the
  order the tabs had before. *Move to New Tab* takes a single pane out.

### Fixed
- Accented letters and symbols (è, ù, ❯, ⏺, …) shown as `_` inside tmux: apps started from
  Finder get no locale, so shells now get a UTF-8 `LANG` (from the macOS language and
  region) when none is set.

## [0.1.8] - 2026-12-05

### Added
- **Per-session colours**: any terminal can have its own font and background colour on top
  of the Settings defaults (presets or a colour picker, live preview, reset). Open it with
  right-click ▸ Colours…, the palette icon on a sidebar item, or View ▸ Session Colours….
  Recoloured sessions are marked in the sidebar and tab bar.
- Right-click on a sidebar session opens the terminal menu.

## [0.1.7] - 2026-12-05

### Added
- Right-click menu on tabs: Split Vertically / Horizontally, New Tab, Duplicate Tab, Rename,
  Move Tab Left / Right, Close Pane, Close Other Tabs, Close Tab.
- Right-click menu in the terminal: Copy, Paste, Select All, Clear Buffer, splits, Find,
  Rename, Close Pane.

## [0.1.6] - 2026-12-04

### Added
- **Split panes**: Shell ▸ Split Vertically (⌘D, Ctrl+Shift+E) and Split Horizontally
  (⇧⌘D, Ctrl+Shift+O). The first split sets the tab's direction and later splits follow it.
  Resizable dividers, Close Pane (⌘W), Select Next/Previous Pane (⌘] / ⌘[).

### Changed
- Duplicate Tab moves to ⇧⌘T on macOS (⌘D now splits, as in iTerm); Close Tab is ⌥⌘W.

### Fixed
- Characters such as `>` drawn as `-` or `_` on macOS: the default font stack no longer
  uses `ui-monospace`, which WebKit resolves for the DOM but not for the WebGL glyph canvas,
  and the terminal re-measures its cell once web fonts have loaded.

## [0.1.5] - 2026-12-04

### Fixed
- The macOS app showed the stock Wails icon: the leftover `Assets.car` and
  `CFBundleIconName` took precedence over `icons.icns`. Both are gone, so the
  Phosphor Glass icon is used in the Dock, Finder and app switcher.

### Changed
- The `.dmg` uses the new icon for its file icon and has an ivpterm background.

## [0.1.4] - 2026-12-04

### Changed
- Retro skins are now **phosphor font-colour presets** (Green P1, Amber P3, White P4,
  Mint P31, Orange, Ice) plus a free colour picker. They colour the terminal text only;
  the window keeps its colour scheme.
- "Phosphor glow and scanlines" and "Monochrome" are separate switches that work with
  any scheme and any font colour.

## [0.1.3] - 2026-12-04

### Changed
- New app icon, "Phosphor Glass": a glowing green `>_` prompt on a dark CRT screen with scanlines.

## [0.1.2] - 2026-12-04

### Added
- Sessions are named **Term-1 … Term-N** by default (lowest free number).
- Font colour setting: scheme default, quick presets or any colour.
- Retro monitor skins: Green, Amber, White and Ice Phosphor, Slate Terminal, DOS Blue,
  with an optional CRT effect (phosphor glow, scanlines, vignette).
- Bundled VT323 font for the full 80s look.

## [0.1.1] - 2026-12-04

### Added
- Settings dialog (⚙ in the tab bar, ⌘,): terminal font, font size and six colour
  schemes (Midnight, Solarized Dark/Light, Gruvbox Dark, Nord, Paper) with live preview.
- Rename button on every session in the sidebar.
- Live working directory on macOS: the sidebar follows every `cd`.

### Fixed
- macOS: the brand and the sidebar toggle no longer overlap the window's traffic lights.
- Sessions without a shell title are named after their current folder.

## [0.1.0] - 2026-12-04

### Added
- Initial project: Go + Wails v3 backend with real PTYs (Unix PTY / ConPTY).
- xterm.js frontend with WebGL, Unicode 11, web links, search and font zoom.
- Collapsible, resizable session sidebar that tracks sessions across all windows.
- Multiple windows and tabs, full native menu bar with platform-specific shortcuts.
- CI on macOS, Windows and Linux; tag-driven releases producing `.dmg`, `.exe` and `.deb`.
- Specification in `docs/SPEC.md`.
