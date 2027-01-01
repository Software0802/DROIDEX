#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

extern int ElectronMain(int argc, char **argv);

int main(int argc, char **argv) {
  // Chromium consumes switches (including user-data-dir) before the JS entry.
#ifdef PREVIEW_PROBE
  int allowed = argc == 3 && !strcmp(argv[1], "--use-mock-keychain") &&
                !strcmp(argv[2], "--no-sandbox");
#else
  int allowed = argc == 1 || (argc == 2 && !strncmp(argv[1], "-psn_", 5));
#endif
  if (!allowed || getenv("ELECTRON_DISABLE_SANDBOX")) {
    fputs("DROIDEX Dev refused startup arguments\n", stderr);
    return 1;
  }

  // Keep Electron's handling of closed descriptors when launched by Finder.
  FILE *streams[] = {stdin, stdout, stderr};
  for (int fd = 0; fd < 3; ++fd) {
    struct stat st;
    if (fstat(fd, &st) == -1 && errno == EBADF &&
        !freopen("/dev/null", fd == 0 ? "r" : "w", streams[fd]))
      return 1;
  }
  return ElectronMain(argc, argv);
}
