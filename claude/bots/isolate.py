"""Trusted Linux launcher, already inside unshare -Urnmpi. No guest code runs before exec."""
import ctypes
import errno
import json
import os
from pathlib import Path
import re
import resource
import subprocess
import sys

root, source, settings, executable, *args = sys.argv[1:]
limits = json.loads(settings)
root = Path(root)
libc = ctypes.CDLL(None, use_errno=True)
sec = ctypes.CDLL("libseccomp.so.2")


def checked(result):
    if result < 0:
        raise RuntimeError(f"isolation setup failed ({result}, errno {ctypes.get_errno()})")


def mount(*args):
    subprocess.run(["/usr/bin/mount", "-n", *args], check=True, stdin=subprocess.DEVNULL)


def expose(source, absolute):
    dest = root / absolute.lstrip("/")
    dest.parent.mkdir(parents=True, exist_ok=True)
    if os.path.isdir(source):
        dest.mkdir(exist_ok=True)
    else:
        dest.touch()
    mount("--bind", str(source), str(dest))
    mount("-o", "remount,bind,ro,nosuid,nodev", str(dest))


def runtime(program):
    # Only host-selected system interpreters reach ldd. Never inspect a guest executable with it.
    libs = subprocess.check_output(["/usr/bin/ldd", program], text=True)
    for path in sorted(set(re.findall(r"(/[^\s]+)\s+\(", libs))):
        expose(path, path)
    expose(program, program)


mount("--make-rprivate", "/")
mount("-t", "tmpfs", "-o", "nosuid,nodev,size=16M", "tmpfs", str(root))
expose(source, "/bot")
if executable == "/usr/bin/node":
    runtime(executable)
elif executable == "/usr/bin/python3":
    runtime(executable)
    stdlib = f"/usr/lib/python{sys.version_info.major}.{sys.version_info.minor}"
    expose(stdlib, stdlib)
elif not executable.startswith("/bot/"):
    raise ValueError("unknown runtime")
(root / "tmp").mkdir()
mount("-t", "tmpfs", "-o", f"nosuid,nodev,noexec,size={limits['tempMiB']}M", "tmpfs", str(root / "tmp"))
mount("-o", "remount,bind,ro,nosuid,nodev", str(root))
os.chroot(root)
os.chdir("/bot")

# Drop root's namespace privileges on exec, lock the securebits and forbid privilege gain.
checked(libc.prctl(28, 15, 0, 0, 0))  # PR_SET_SECUREBITS: NOROOT and NO_SETUID_FIXUP, locked
checked(libc.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
resource.setrlimit(resource.RLIMIT_NOFILE, (limits["fileDescriptors"],) * 2)
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
# Node reserves a large VM cage. Bound resident allocations through its heap switch and
# bound the address space separately for every language (including external ArrayBuffers).
resource.setrlimit(resource.RLIMIT_AS, (limits["addressSpaceMiB"] << 20,) * 2)

# Socket creation is unnecessary even on loopback. Retain the inherited protocol descriptors.
sec.seccomp_init.restype = ctypes.c_void_p
ctx = ctypes.c_void_p(sec.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
if not ctx.value:
    raise MemoryError()
for name in ("socket", "socketpair", "io_uring_setup", "unshare", "setns", "mount", "ptrace",
             "bpf", "fork", "vfork", "clone3"):
    nr = sec.seccomp_syscall_resolve_name(name.encode())
    if nr >= 0:
        # libc falls back to clone for pthread_create when clone3 is unavailable.
        action = 0x50000 | (errno.ENOSYS if name == "clone3" else errno.EPERM)
        checked(sec.seccomp_rule_add(ctx, action, nr, 0))


class Comparison(ctypes.Structure):
    _fields_ = [("arg", ctypes.c_uint), ("op", ctypes.c_uint),
                ("mask", ctypes.c_uint64), ("value", ctypes.c_uint64)]


# clone may create threads only (CLONE_THREAD). One PID per bot.
checked(sec.seccomp_rule_add_array(ctx, 0x50000 | errno.EPERM,
        sec.seccomp_syscall_resolve_name(b"clone"), 1, ctypes.byref(Comparison(0, 7, 0x10000, 0))))
checked(sec.seccomp_load(ctx))
os.write(3, b"ready\n")
os.close(3)
os.execve(executable, [executable, *args], {"PATH": "/usr/bin", "HOME": "/tmp", "TMPDIR": "/tmp", "LANG": "C"})
