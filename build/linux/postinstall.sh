#!/bin/sh
# ivpterm .deb post-install. Kept outside build/linux/nfpm, which Wails regenerates.

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

# WebKitGTK's sandbox needs unprivileged user namespaces; where AppArmor restricts
# them (Ubuntu 23.10+), install a profile that allows them for ivpterm. Systems with
# an older AppArmor (no abi 4.0) have no such restriction and get nothing.
if [ -f /usr/share/ivpterm/apparmor/ivpterm ] && [ -f /etc/apparmor.d/abi/4.0 ]; then
  cp /usr/share/ivpterm/apparmor/ivpterm /etc/apparmor.d/ivpterm
  if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
    apparmor_parser -r -T -W /etc/apparmor.d/ivpterm || echo "ivpterm: could not load the AppArmor profile" >&2
  fi
fi

exit 0
