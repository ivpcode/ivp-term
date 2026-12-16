#!/usr/bin/env python3
"""Adds ivpterm's own entries to nfpm.yaml, which `wails3 task update:build-assets`
regenerates: the `ivpt` command link, the AppArmor profile and the install scripts."""
import re
import sys

path = sys.argv[1] if len(sys.argv) > 1 else "build/linux/nfpm/nfpm.yaml"
s = open(path).read()

extra = [
    ('dst: "/usr/local/bin/ivpt"\n',
     '  - src: "/usr/local/bin/ivpterm"\n    dst: "/usr/local/bin/ivpt"\n    type: symlink\n'),
    ('dst: "/usr/share/ivpterm/apparmor/ivpterm"',
     '  - src: "./build/linux/apparmor/ivpterm"\n    dst: "/usr/share/ivpterm/apparmor/ivpterm"\n'),
]
for marker, entry in extra:
    if marker not in s:
        s = s.replace("contents:\n", "contents:\n" + entry, 1)

# Our own menu entry, named after the application id so the dock matches the window
# (Wails generates ivpterm.desktop), and the icon in the sizes desktops look for.
s = re.sub(r'(?m)^  - src: "[^"]*\.desktop"\n    dst: "/usr/share/applications/[^"]*"\n', "", s)
s = re.sub(r'(?m)^  - src: "[^"]*"\n    dst: "/usr/share/icons/hicolor/[^"]*"\n', "", s)
entries = '  - src: "./build/linux/com.ivpcode.ivpterm.desktop"\n    dst: "/usr/share/applications/com.ivpcode.ivpterm.desktop"\n'
for size in (48, 64, 128, 256, 512):
    entries += f'  - src: "./build/linux/icons/{size}.png"\n    dst: "/usr/share/icons/hicolor/{size}x{size}/apps/ivpterm.png"\n'
s = s.replace("contents:\n", "contents:\n" + entries, 1)

s = re.sub(r'(?m)^  postinstall: .*$', '  postinstall: "./build/linux/postinstall.sh"', s)
if not re.search(r'(?m)^  postremove: ', s):
    s = re.sub(r'(?m)^(  postinstall: .*)$', r'\1\n  postremove: "./build/linux/postremove.sh"', s, count=1)

open(path, "w").write(s)
print(s)
