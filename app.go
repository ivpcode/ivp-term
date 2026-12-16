package main

import (
	"embed"
	"fmt"
	"runtime"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const repoURL = "https://github.com/ivpcode/ivp-term"

// App wires the Wails application, its windows and the native menu together.
type App struct {
	wails    *application.App
	terminal *TerminalService

	mu        sync.Mutex
	windowSeq int
}

// NewApp builds the application but does not start it.
func NewApp(assets embed.FS) *App {
	a := &App{}
	a.terminal = newTerminalService(a)

	a.wails = application.New(application.Options{
		Name:        "ivpterm",
		Description: "A terminal you won't get bored of",
		Services: []application.Service{
			application.NewService(a.terminal),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			// Like Terminal.app: closing the last window keeps the app alive.
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		// The id GNOME and KDE match windows to the menu entry with: the .desktop file
		// is com.ivpcode.ivpterm.desktop (the default, org.wails.ivpterm, matched
		// nothing, so the dock showed a generic icon).
		Linux: application.LinuxOptions{ApplicationID: "com.ivpcode.ivpterm"},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "com.ivpcode.ivpterm",
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				a.NewWindow()
			},
		},
	})

	// Clicking the Dock icon with no windows open creates a new one.
	a.wails.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) {
		if len(a.wails.Window.GetAll()) == 0 {
			a.NewWindow()
		}
	})

	a.wails.Menu.Set(a.buildMenu())
	return a
}

// Run opens the first window and blocks until the app quits.
func (a *App) Run() error {
	installTitlebarContextClick()
	a.NewWindow()
	return a.wails.Run()
}

// NewWindow opens a new terminal window. The frontend creates its first tab.
func (a *App) NewWindow() *application.WebviewWindow {
	a.mu.Lock()
	a.windowSeq++
	name := fmt.Sprintf("win-%d", a.windowSeq)
	a.mu.Unlock()

	w := a.wails.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:               name,
		Title:              "ivpterm",
		Width:              1100,
		Height:             700,
		MinWidth:           480,
		MinHeight:          280,
		UseApplicationMenu: true,
		BackgroundColour:   application.NewRGB(14, 16, 22),
		URL:                "/",
		// Linux: no system title bar by default; the tab strips drag the window and
		// carry minimise/maximise/close. Settings can bring the system bar back.
		Frameless: runtime.GOOS == "linux",
		Mac: application.MacWindow{
			// The window drags from the CSS regions (--wails-draggable: drag), which
			// leave the tabs and buttons out. Right-click and Ctrl+click on the tabs,
			// under the title bar, reach the page through installTitlebarContextClick.
			Backdrop: application.MacBackdropTranslucent,
			TitleBar: application.MacTitleBarHiddenInset,
		},
	})

	// A closing window detaches its sessions: they keep running in the daemon.
	w.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		a.terminal.DetachWindow(name)
	})
	return w
}

// emit broadcasts an event to every window; payloads carry the target window
// or session id so each window can pick what concerns it.
func (a *App) emit(name string, data any) {
	if a.wails != nil {
		a.wails.Event.Emit(name, data)
	}
}

// action sends a menu command to the focused window.
func (a *App) action(name string) func(*application.Context) {
	return func(*application.Context) {
		w := a.wails.Window.Current()
		if w == nil {
			if name == "new-tab" {
				a.NewWindow()
			}
			return
		}
		a.emit(EventMenuAction, TargetEvent{Window: w.Name(), Action: name})
	}
}

// key maps a shortcut to the platform convention: ⌘ on macOS, Ctrl+Shift on
// Windows/Linux (plain Ctrl+letter belongs to the shell: ^C, ^W, ^T…).
func key(k string) string {
	if runtime.GOOS == "darwin" {
		return "CmdOrCtrl+" + k
	}
	return "Ctrl+Shift+" + k
}

func (a *App) buildMenu() *application.Menu {
	isMac := runtime.GOOS == "darwin"
	menu := a.wails.NewMenu()

	if isMac {
		menu.AddRole(application.AppMenu)
	}

	// Split shortcuts follow iTerm on macOS (⌘D / ⌘⇧D) and Terminator elsewhere.
	// Shift+[ is "{" on most layouts, so GTK never matches it: use PageUp/Down there.
	dupKey, splitV, splitH := "Ctrl+Shift+D", "Ctrl+Shift+E", "Ctrl+Shift+O"
	nextPane, prevPane, expandKey := "Ctrl+Shift+Page Down", "Ctrl+Shift+Page Up", "Ctrl+Shift+X"
	if isMac {
		expandKey = "CmdOrCtrl+Shift+X"
		dupKey, splitV, splitH = "CmdOrCtrl+Shift+T", "CmdOrCtrl+D", "CmdOrCtrl+Shift+D"
		nextPane, prevPane = "CmdOrCtrl+]", "CmdOrCtrl+["
	}

	// Shell
	shell := menu.AddSubmenu("Shell")
	shell.Add("New Window").SetAccelerator(key("N")).OnClick(func(*application.Context) { a.NewWindow() })
	shell.Add("New Tab").SetAccelerator(key("T")).OnClick(a.action("new-tab"))
	shell.Add("Duplicate Tab").SetAccelerator(dupKey).OnClick(a.action("duplicate-tab"))
	shell.AddSeparator()
	// The terminal area is made of sections, each with its own tabs. Split moves the
	// current tab into a new section on the right (or below); Merge All puts every
	// tab back in a single section.
	shell.Add("Split Vertically").SetAccelerator(splitV).OnClick(a.action("split-vertical"))
	shell.Add("Split Horizontally").SetAccelerator(splitH).OnClick(a.action("split-horizontal"))
	shell.Add("Merge Section").OnClick(a.action("merge-section"))
	shell.Add("Merge All (Restore)").SetAccelerator(expandKey).OnClick(a.action("expand"))
	shell.Add("Maximize Section (Restore)").OnClick(a.action("maximize-section"))
	shell.Add("Equalize Sizes").OnClick(a.action("equalize"))
	shell.AddSeparator()
	shell.Add("Rename Tab…").SetAccelerator(key("R")).OnClick(a.action("rename-tab"))
	shell.AddSeparator()
	shell.Add("Detach (Keep Running)").OnClick(a.action("detach-pane"))
	shell.Add("Close Tab").SetAccelerator(key("W")).OnClick(a.action("close-tab"))
	closeWin := shell.Add("Close Window").OnClick(func(*application.Context) {
		if w := a.wails.Window.Current(); w != nil {
			w.Close()
		}
	})
	if isMac {
		closeWin.SetAccelerator("CmdOrCtrl+Shift+W")
	} else {
		closeWin.SetAccelerator("Alt+F4")
		shell.AddSeparator()
		shell.Add("Quit").SetAccelerator("Ctrl+Shift+Q").OnClick(func(*application.Context) { a.wails.Quit() })
	}

	// Edit — custom items so copy/paste work on the terminal selection,
	// not just on DOM text.
	edit := menu.AddSubmenu("Edit")
	edit.Add("Copy").SetAccelerator(key("C")).OnClick(a.action("copy"))
	edit.Add("Paste").SetAccelerator(key("V")).OnClick(a.action("paste"))
	edit.Add("Select All").SetAccelerator(key("A")).OnClick(a.action("select-all"))
	edit.AddSeparator()
	edit.Add("Clear Buffer").SetAccelerator(key("K")).OnClick(a.action("clear"))
	edit.AddSeparator()
	edit.Add("Find…").SetAccelerator(key("F")).OnClick(a.action("find"))
	edit.Add("Find Next").SetAccelerator(key("G")).OnClick(a.action("find-next"))

	// View
	view := menu.AddSubmenu("View")
	view.Add("Settings…").SetAccelerator("CmdOrCtrl+,").OnClick(a.action("settings"))
	view.Add("Session Colours…").OnClick(a.action("session-colors"))
	view.AddSeparator()
	view.Add("Toggle Sidebar").SetAccelerator(key("S")).OnClick(a.action("toggle-sidebar"))
	view.AddSeparator()
	view.Add("Bigger").SetAccelerator("CmdOrCtrl+=").OnClick(a.action("font-bigger"))
	view.Add("Smaller").SetAccelerator("CmdOrCtrl+-").OnClick(a.action("font-smaller"))
	view.Add("Actual Size").SetAccelerator("CmdOrCtrl+0").OnClick(a.action("font-reset"))
	view.AddSeparator()
	view.AddRole(application.ToggleFullscreen)

	// Window
	win := menu.AddSubmenu("Window")
	win.AddRole(application.Minimise)
	win.AddRole(application.Zoom)
	win.AddSeparator()
	win.Add("Show Next Tab").SetAccelerator("Ctrl+Tab").OnClick(a.action("next-tab"))
	win.Add("Show Previous Tab").SetAccelerator("Ctrl+Shift+Tab").OnClick(a.action("prev-tab"))
	win.AddSeparator()
	win.Add("Select Next Section").SetAccelerator(nextPane).OnClick(a.action("next-pane"))
	win.Add("Select Previous Section").SetAccelerator(prevPane).OnClick(a.action("prev-pane"))
	win.AddSeparator()
	for i := 1; i <= 9; i++ {
		accel := fmt.Sprintf("CmdOrCtrl+%d", i)
		if !isMac {
			accel = fmt.Sprintf("Alt+%d", i)
		}
		win.Add(fmt.Sprintf("Select Tab %d", i)).SetAccelerator(accel).OnClick(a.action(fmt.Sprintf("select-tab-%d", i)))
	}
	if isMac {
		win.AddSeparator()
		win.AddRole(application.BringAllToFront)
	}

	// Help
	help := menu.AddSubmenu("Help")
	help.Add("ivpterm on GitHub").OnClick(func(*application.Context) { _ = a.wails.Browser.OpenURL(repoURL) })
	help.Add("Report an Issue…").OnClick(func(*application.Context) { _ = a.wails.Browser.OpenURL(repoURL + "/issues/new") })
	if runtime.GOOS != "windows" {
		help.AddSeparator()
		help.Add("Install Command Line Tool…").OnClick(func(*application.Context) { go a.installCLI() })
	}
	if !isMac {
		help.AddSeparator()
		help.Add("About ivpterm").OnClick(func(*application.Context) { a.wails.Menu.ShowAbout() })
	}

	return menu
}
