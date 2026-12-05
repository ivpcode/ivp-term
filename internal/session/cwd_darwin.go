//go:build darwin && cgo

package session

/*
#include <libproc.h>
#include <sys/proc_info.h>
#include <string.h>

static int ivp_pid_cwd(int pid, char *buf, int len) {
	struct proc_vnodepathinfo vpi;
	int n = proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &vpi, sizeof(vpi));
	if (n <= 0) {
		return -1;
	}
	strncpy(buf, vpi.pvi_cdir.vip_path, len - 1);
	buf[len - 1] = 0;
	return 0;
}
*/
import "C"

import "unsafe"

// processCwd returns the current working directory of pid using libproc.
func processCwd(pid int) string {
	buf := make([]byte, 4096)
	if C.ivp_pid_cwd(C.int(pid), (*C.char)(unsafe.Pointer(&buf[0])), C.int(len(buf))) != 0 {
		return ""
	}
	return C.GoString((*C.char)(unsafe.Pointer(&buf[0])))
}
