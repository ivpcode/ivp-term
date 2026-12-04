# Contributing to ivpterm

Thanks for helping make terminals less boring!

## Getting started

1. Install Go 1.26+, Node 22+ and the Wails CLI:
   `go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0`
2. Linux only: `sudo apt install libgtk-4-dev libwebkitgtk-6.0-dev pkg-config`
3. Run `wails3 dev` from the repo root.

## Guidelines

- Read [docs/SPEC.md](docs/SPEC.md) before larger changes. If your change alters
  behaviour, menus, shortcuts or the Go ↔ frontend contract, update the spec in the same PR.
- Go: `gofmt` and `go vet ./...` must be clean.
- Frontend: `npx tsc --noEmit -p frontend` must pass. Keep it framework-free.
- Keep PRs focused: one feature or fix per PR.
- Use clear commit messages in the imperative mood ("Add split panes", not "Added…").

## Reporting bugs

Open an issue with your OS, ivpterm version (shown in the sidebar footer), your shell
and the steps to reproduce.
