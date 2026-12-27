/*
 * Build-container preload helper for cross-architecture arm64 builds on
 * x86_64 hosts using qemu-user binfmt.
 *
 * Two qemu-user quirks break systemd inside the container:
 *   1. systemd opens its executor via /proc/self/fd/N with O_CLOEXEC; the
 *      binfmt interpreter needs that fd after execve. Keep it open for the
 *      systemd-executor path only.
 *   2. SO_PEERGROUPS getsockopt mishandles its optlen update, making sd-bus
 *      loop forever. Report no supplementary groups instead.
 *
 * This is injected only into the temporary build root and removed before the
 * final image is unmounted.
 */
typedef unsigned long size_t;
typedef unsigned int mode_t;
typedef __builtin_va_list va_list;

#define va_start(ap, last) __builtin_va_start(ap, last)
#define va_arg(ap, type) __builtin_va_arg(ap, type)
#define va_end(ap) __builtin_va_end(ap)

#define AT_FDCWD (-100)
#define O_CREAT 0100
#define O_TMPFILE 020200000
#define O_CLOEXEC 02000000
#define SOL_SOCKET 1
#define SO_PEERGROUPS 59

extern int *__errno_location(void);

static long rc_syscall5(long nr, long a, long b, long c, long d, long e) {
  register long x0 __asm__("x0") = a;
  register long x1 __asm__("x1") = b;
  register long x2 __asm__("x2") = c;
  register long x3 __asm__("x3") = d;
  register long x4 __asm__("x4") = e;
  register long x8 __asm__("x8") = nr;
  __asm__ volatile("svc #0" : "+r"(x0)
                   : "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x8)
                   : "memory", "cc");
  if (x0 < 0) {
    *__errno_location() = (int)-x0;
    return -1;
  }
  return x0;
}

static long rc_openat(int dirfd, const char *path, int flags, mode_t mode) {
  return rc_syscall5(56 /* __NR_openat */, dirfd, (long)path, flags, mode, 0);
}

static int is_systemd_executor(const char *path) {
  static const char needle[] = "systemd-executor";
  const char *start = path;
  int n = 0;
  if (!path) return 0;
  while (*path) path++;
  while (n < 16 && path > start) {
    path--;
    n++;
  }
  if (n != 16) return 0;
  for (int i = 0; i < 16; i++) {
    if (path[i] != needle[i]) return 0;
  }
  return 1;
}

static int fix_open_flags(const char *path, int flags) {
  if (is_systemd_executor(path)) flags &= ~O_CLOEXEC;
  return flags;
}

static mode_t open_mode(int flags, va_list *ap) {
  if (flags & (O_CREAT | O_TMPFILE)) return va_arg(*ap, mode_t);
  return 0;
}

int openat(int dirfd, const char *path, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  mode_t mode = open_mode(flags, &ap);
  va_end(ap);
  return (int)rc_openat(dirfd, path, fix_open_flags(path, flags), mode);
}

int openat64(int dirfd, const char *path, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  mode_t mode = open_mode(flags, &ap);
  va_end(ap);
  return (int)rc_openat(dirfd, path, fix_open_flags(path, flags), mode);
}

int open(const char *path, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  mode_t mode = open_mode(flags, &ap);
  va_end(ap);
  return (int)rc_openat(AT_FDCWD, path, fix_open_flags(path, flags), mode);
}

int open64(const char *path, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  mode_t mode = open_mode(flags, &ap);
  va_end(ap);
  return (int)rc_openat(AT_FDCWD, path, fix_open_flags(path, flags), mode);
}

int getsockopt(int fd, int level, int optname, void *optval, unsigned int *optlen) {
  if (level == SOL_SOCKET && optname == SO_PEERGROUPS) {
    if (optlen) *optlen = 0;
    return 0;
  }
  return (int)rc_syscall5(209 /* __NR_getsockopt */, fd, level, optname,
                          (long)optval, (long)optlen);
}
