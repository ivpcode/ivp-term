<div align="center">

# ivp**term**

**A terminal for people who got bored of their terminal.**

Go + xterm.js · a sidebar that remembers every session you forgot you opened · real tabs, real windows, real menus.

[![CI](https://github.com/ivpcode/ivp-term/actions/workflows/ci.yml/badge.svg)](https://github.com/ivpcode/ivp-term/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ivpcode/ivp-term?include_prereleases&sort=semver)](https://github.com/ivpcode/ivp-term/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-7aa2ff.svg)](LICENSE)

</div>

---

## Why

macOS Terminal does its job. It just does it the same way it did in 2005.
ivpterm is a small, hackable terminal that keeps track of your sessions for you,
looks good doing it, and runs the same on macOS, Windows and Linux.

## Features

- ♾️ **Sessions that keep running** — quit the app and your shells stay alive; reopen it
  and they come back as tabs, history included. Close a tab to end its shell, or
  **Detach** it to leave it running in the background. A simpler tmux, built in.
- 🔌 **Attach over SSH** — the `ivpt` command lists, attaches to and starts the same
  sessions from any terminal: `ivpt ls`, `ivpt a 2`, `Ctrl-\` to detach.
- 🌐 **Knows where you are** — `ssh` into a server and the sidebar shows
  `⇄ user@host:~/dir` instead of the local folder.
- 🗂 **Session sidebar** — collapsible and resizable. It lists every shell in every window
  with its live title, working directory and status (running, background output, bell, exited).
  Click a session in another window to jump straight to it.
- 🎨 **Settings** (⚙ or ⌘,): terminal font, size and colour, six modern colour schemes
  (light ones included) and a live preview.
- 📺 **Phosphor text**: one-click green, amber, white, mint, orange or ice phosphor font
  colours (or any colour), optional CRT glow and scanlines, a monochrome mode and the
  bundled VT323 font. 1987 called, it wants its terminal back.
- ✏️ **Rename any session** from the sidebar (default names: Term-1, Term-2, …). Below each name you always see the folder the shell is in right now.
- 🪟 **Windows and tabs** — new window, new tab, duplicate tab (same cwd), rename, close,
  ⌘1…⌘9, next/previous tab.
- ◫ **Sections, each with its own tabs** — split a tab into a new section on the right or
  below (or left / above), drag tabs between sections, merge them back, maximize one,
  equalize sizes. No extra shells, and the arrangement comes back when you reopen the app.
- 🎨 **Per-session colours** — give any terminal its own font and background colour (presets or any colour) on top of the Settings defaults: right-click ▸ Colours…, the ⋯ menu in the sidebar, or View ▸ Session Colours….
- 🖱️ **Right-click menus** on every tab (split, move, merge, maximize, rename, colours, detach, close), sidebar entries and inside the terminal (copy, paste, clear, split, find).
- 🍔 **A complete native menu bar** — Shell, Edit, View, Window, Help, with platform-correct
  shortcuts (⌘ on macOS, Ctrl+Shift on Windows/Linux, so `^C` stays yours).
- ⚡ **xterm.js** with WebGL rendering, true colour, Unicode 11, clickable links,
  10k-line scrollback, find-in-buffer and font zoom.
- 🐚 **Real PTYs** — Unix PTY on macOS/Linux, ConPTY on Windows. Your login shell, your `PATH`.
- ⌥ **Option is not Meta** on macOS by default, so `@ # [ ] { }` work on non-US keyboards.
- 📦 **Installers on every release**: `.dmg`, `.exe`, `.deb`.

## Install

Grab the latest build from the **[Releases page](https://github.com/ivpcode/ivp-term/releases)**.

| Platform | File | Notes |
|---|---|---|
| macOS 12+ (Apple Silicon & Intel) | `ivpterm-<ver>-macos-universal.dmg` | Drag to Applications. The build is ad-hoc signed: on first launch right-click → **Open**. |
| Windows 10/11 | `ivpterm-<ver>-windows-amd64-setup.exe` | Installs WebView2 if missing. |
| Ubuntu 24.04+ / Debian 13+ | `ivpterm_<ver>_amd64.deb` | `sudo apt install ./ivpterm_<ver>_amd64.deb` (not `dpkg -i`: apt installs the GTK/WebKit dependencies). On Ubuntu it also installs an AppArmor profile so WebKit's sandbox can start. |
| Servers (Linux amd64/arm64, macOS) | `ivpt-<ver>-linux-<arch>.tar.gz`, `ivpt-<ver>-macos-universal.tar.gz` | Command line only, see [Server edition](#server-edition). |

## Sessions over SSH

ivpterm's shells live in a small background daemon, not in the app window. Any
terminal on the same machine, including an SSH login, can attach to them:

```bash
ivpt ls            # list sessions: in the app, attached, or detached
ivpt a             # attach (one session: straight in; several: pick from a list)
ivpt a 2           # attach to Term-2 (by number, Term-N or name)
ivpt a work        # attach to "work", starting it if it does not exist
ivpt a agent -c ~/proj -e "claude --resume"   # start it in a folder, running a command
ivpt a agent -d -e "make watch"               # start it in the background, no attach
ivpt new work      # start a session called "work" and attach
ivpt rename 2 api  # rename a session
ivpt kill work     # end a session and its programs
ivpt kill-server   # end every session and stop the daemon
```

While attached, a blue bar on the last row shows `ivpt <version> │ <session> │ <host>` and
the detach key, so you always know you are inside a session (`--no-bar` or
`IVPT_STATUS=off` hides it). A session started with `-e` runs the command through your login
shell (so it is not written to the shell history) and ends when the command does.
Press `Ctrl-\` to detach: the session keeps running. A session can be shown in the
app and in an SSH terminal at the same time; the size follows whoever typed last.

- **macOS**: Help ▸ *Install Command Line Tool…* links `ivpt` into `/usr/local/bin`
  (or run `/Applications/ivpterm.app/Contents/MacOS/ivpterm` directly).
- **Linux**: the `.deb` installs `ivpt` for you (Help ▸ *Install Command Line Tool…* otherwise).
- **Windows**: sessions end when the app quits; `ivpt` is not available yet.

After an update the old daemon keeps running your sessions; it is replaced once you
close them all (or run `ivpt kill-server`).

**Dropped connections come back by themselves.** Run `ivpt a <name>` on a server over
SSH from the app: if the connection drops, the app notices (ivpt never said it
detached), shows *Reconnecting in 3s… — Reconnect Now · Cancel* and types the same ssh
command again with `ivpt a <name>`, retrying with longer pauses. The session on the
server kept running, so you are back where you were. Any terminal whose ssh ended also
has *Reconnect to user@host* in its right-click menu. Needs `ivpt` 0.8.0 on the server.

## Server edition

`ivpt` on its own: persistent sessions and the command line, no desktop app, no GUI
libraries. One static binary (~4 MB) for the machines you reach over SSH — a simpler tmux.

```bash
curl -L https://github.com/ivpcode/ivp-term/releases/latest/download/ivpt-<ver>-linux-amd64.tar.gz | tar xz
sudo install ivpt /usr/local/bin/
```

Then `ivpt` attaches (or starts a session), `Ctrl-\` detaches, and every command above
works. Use `linux-arm64` for ARM boards and servers. If the desktop app is installed on
the same machine, both share the same sessions.

## Keyboard shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| New window | ⌘N | Ctrl+Shift+N |
| New tab | ⌘T | Ctrl+Shift+T |
| Duplicate tab | ⇧⌘T | Ctrl+Shift+D |
| Split vertically (tab to a new section on the right) | ⌘D | Ctrl+Shift+E |
| Split horizontally (tab to a new section below) | ⇧⌘D | Ctrl+Shift+O |
| Merge all (one section again) | ⇧⌘X | Ctrl+Shift+X |
| Next / previous section | ⌘] / ⌘[ | Ctrl+Shift+PgDn / Ctrl+Shift+PgUp |
| Close tab | ⌘W | Ctrl+Shift+W |
| Rename tab | ⌘R | Ctrl+Shift+R |
| Toggle sidebar | ⌘S | Ctrl+Shift+S |
| Settings | ⌘, | Ctrl+, |
| Copy / Paste | ⌘C / ⌘V | Ctrl+Shift+C / Ctrl+Shift+V |
| Find | ⌘F | Ctrl+Shift+F |
| Clear buffer | ⌘K | Ctrl+Shift+K |
| Zoom in / out / reset | ⌘= / ⌘- / ⌘0 | Ctrl+= / Ctrl+- / Ctrl+0 |
| Go to tab 1…9 | ⌘1…⌘9 | Alt+1…Alt+9 |
| Next / previous tab | ⌃Tab / ⌃⇧Tab | Ctrl+Tab / Ctrl+Shift+Tab |

## Build from source

Requirements: **Go 1.26+**, **Node 22+**, and the [Wails v3 CLI](https://v3.wails.io).

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0
```

On Linux you also need GTK 4 and WebKitGTK 6:

```bash
sudo apt install libgtk-4-dev libwebkitgtk-6.0-dev pkg-config
```

Then, from the repository root:

```bash
wails3 dev          # run with hot reload
```

```bash
wails3 build        # produce bin/ivpterm
```

```bash
wails3 package      # .app on macOS, NSIS .exe on Windows, .deb on Linux
```

## How it works

```
Go (Wails v3)                                   Webview (per window)
 App ── native menu, windows                     xterm.js tabs
  └─ TerminalService ◄── bindings / events ──►   sidebar, tab bar, find
       │ unix socket
 ivpterm daemon ── session.Manager ── go-pty ── your shell
       ▲ unix socket
 ivpt a (any terminal, SSH)
```

The daemon owns the PTYs and keeps them running when no client is attached; the app
and the `ivpt` command attach to them and stream their output. The
frontend is plain TypeScript and xterm.js, with no UI framework. The full design,
including the event contract, menu map and roadmap, is in **[docs/SPEC.md](docs/SPEC.md)**.

```
.
├── main.go, app.go           # entry point, windows, menu
├── terminalservice.go        # API bound to the frontend
├── cmd/ivpt/                 # server edition: ivpt without the GUI
├── internal/cli/             # the ivpt command (ls, a, new, kill…)
├── internal/daemon/          # session daemon, client, socket
├── internal/ipc/             # wire protocol
├── internal/session/         # PTY lifecycle & session registry
├── frontend/src/             # TypeScript UI (xterm.js)
├── build/                    # per-platform packaging (Wails)
└── .github/workflows/        # CI + release (dmg, exe, deb)
```

## Releasing

Push a semver tag and GitHub Actions does the rest:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

Alternatively, push a branch named `release/vX.Y.Z`: the workflow creates the tag for you.

The [release workflow](.github/workflows/release.yml) builds the universal `.dmg`,
the Windows installer and the `.deb`, then publishes them with SHA-256 checksums.

## Roadmap

Shell integration → SSH profiles → mobile client.
See [docs/SPEC.md § Roadmap](docs/SPEC.md#9-roadmap).

## Contributing

Issues and PRs are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

[MIT](LICENSE) © ivpcode
