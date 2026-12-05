//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// With the hidden-inset title bar the web page runs under the window's title bar
// and toolbar band (about 52 px). AppKit lets plain clicks there through to the
// page but keeps right-clicks and Ctrl+clicks for itself, so the tab strip at the
// top never got a context menu. This monitor hands exactly those clicks in that
// band to the WKWebView; everything else, and the traffic lights, stay untouched.

static BOOL ivpCtrlForwarded = NO;

static WKWebView* ivpFindWebView(NSView* v) {
	if ([v isKindOfClass:[WKWebView class]]) return (WKWebView*)v;
	for (NSView* s in v.subviews) {
		WKWebView* w = ivpFindWebView(s);
		if (w) return w;
	}
	return nil;
}

static void ivpInstallTitlebarContextClick(void) {
	dispatch_async(dispatch_get_main_queue(), ^{
		NSEventMask mask = NSEventMaskRightMouseDown | NSEventMaskRightMouseUp |
		                   NSEventMaskLeftMouseDown | NSEventMaskLeftMouseUp;
		[NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent*(NSEvent* e) {
			NSWindow* w = e.window;
			if (w == nil || !(w.styleMask & NSWindowStyleMaskFullSizeContentView)) return e;
			if (e.type == NSEventTypeLeftMouseUp) {
				if (!ivpCtrlForwarded) return e;
				ivpCtrlForwarded = NO;
				WKWebView* wv = ivpFindWebView(w.contentView);
				if (wv == nil) return e;
				[wv mouseUp:e];
				return nil;
			}
			BOOL ctrlLeft = e.type == NSEventTypeLeftMouseDown &&
			                (e.modifierFlags & NSEventModifierFlagControl) != 0;
			if (e.type == NSEventTypeLeftMouseDown && !ctrlLeft) return e;
			// Only the band AppKit treats as title bar and toolbar.
			if (e.locationInWindow.y <= NSMaxY(w.contentLayoutRect)) return e;
			// Leave the traffic lights alone.
			NSView* hit = [w.contentView.superview hitTest:e.locationInWindow];
			if ([hit isKindOfClass:[NSControl class]]) return e;
			WKWebView* wv = ivpFindWebView(w.contentView);
			if (wv == nil) return e;
			if (ctrlLeft) {
				ivpCtrlForwarded = YES;
				[wv mouseDown:e];
			} else if (e.type == NSEventTypeRightMouseDown) {
				[wv rightMouseDown:e];
			} else {
				[wv rightMouseUp:e];
			}
			return nil;
		}];
	});
}
*/
import "C"

// installTitlebarContextClick makes right-click and Ctrl+click work on the tabs
// that sit under the macOS title bar.
func installTitlebarContextClick() { C.ivpInstallTitlebarContextClick() }
