#include <mach-o/dyld.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    char path[PATH_MAX], executable[PATH_MAX];
    uint32_t length = sizeof(path);
    if (_NSGetExecutablePath(path, &length) || !realpath(path, executable)) return 1;
    char *slash = strrchr(executable, '/');
    if (!slash) return 1;
    *slash = '\0';
    if (chdir(executable) || chdir("../Resources/app")) return 1;
    const char *entry = argc == 2 && !strcmp(argv[1], "--test-window")
        ? "scripts/e2e.mjs" : "apps/desktop/src/main.ts";
    const char *url = argc == 2 && argv[1][0] != '-' ? argv[1] : NULL;
    execl("../../MacOS/node", "Luma", entry, url, (char *)NULL);
    perror("Luma");
    return 1;
}
