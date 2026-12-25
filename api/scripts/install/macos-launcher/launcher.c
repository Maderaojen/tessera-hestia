// The program the macOS LaunchAgent runs: `launcher NODE ARGS...` starts
// NODE ARGS... as its child and stays its parent until the child ends.
//
// Why it exists (docs/reference/host-platform-caveats.md
// macos.tcc.new-node-asks-again): macOS keeps a privacy permission (Full
// Disk Access, Documents, removable volumes…) against the *responsible*
// program, and a child inherits its parent's. Run by launchd directly, node
// is that program, and every new node (an upgrade, another version manager)
// is a stranger that is asked again. Run under this launcher, the launcher
// is: a small program that never changes with node, built once into an app
// bundle at a fixed path (platform-darwin.sh platform_service_launcher) and
// signed with a stable identity, so the system's record (its bundle id and
// designated requirement) still matches after node is replaced.
//
// So it must spawn, not exec (an exec'd node would be the process the
// system looks at), and never disclaim responsibility for the child
// (responsibility_spawnattrs_setdisclaim); node, tmux and every CLI below
// inherit it.
//
// Otherwise it is out of the way: the child gets the same arguments,
// environment, working directory, process group and standard streams;
// the signals launchd and a person send (SIGTERM on bootout and kickstart
// -k, SIGINT, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2) are passed to it; and it
// ends as the child did: the same exit code, or the same signal raised
// again, so launchd's KeepAlive sees what it saw when it ran node itself.
//
// One addition to the environment: HESTIA_HOST_APP, the app bundle this
// runs from, so the backend can name the program the permission belongs to
// (api/src/host-platform/host-app.ts takes it and removes it again, so
// nothing the backend starts inherits it).

#include <errno.h>
#include <mach-o/dyld.h>
#include <limits.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static volatile sig_atomic_t child_pid = 0;

static const int forwarded[] = { SIGTERM, SIGINT, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2 };
#define FORWARDED_COUNT (sizeof forwarded / sizeof forwarded[0])

static void forward(int sig) {
  if (child_pid > 0) kill(child_pid, sig);
}

// The bundle this executable is in: .../Name.app for .../Name.app/Contents/MacOS/exe.
static int bundle_path(char *out, size_t size) {
  char raw[PATH_MAX];
  uint32_t len = sizeof raw;
  if (_NSGetExecutablePath(raw, &len) != 0) return -1;
  if (!realpath(raw, out) || strlen(out) >= size) return -1;
  for (int i = 0; i < 3; i++) {
    char *slash = strrchr(out, '/');
    if (!slash || slash == out) return -1;
    *slash = '\0';
  }
  size_t n = strlen(out);
  return n > 4 && strcmp(out + n - 4, ".app") == 0 ? 0 : -1;
}

int main(int argc, char *argv[]) {
  if (argc < 2) {
    fprintf(stderr, "hestia launcher: usage: %s PROGRAM [ARGS...]\n", argv[0]);
    return 64;
  }

  char app[PATH_MAX];
  if (bundle_path(app, sizeof app) == 0) setenv("HESTIA_HOST_APP", app, 1);

  // Handlers before the spawn, and the forwarded signals held until the
  // child's pid is known: one arriving in between reaches the child.
  sigset_t held, previous;
  sigemptyset(&held);
  for (size_t i = 0; i < FORWARDED_COUNT; i++) sigaddset(&held, forwarded[i]);
  sigprocmask(SIG_BLOCK, &held, &previous);
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = forward;
  sigemptyset(&action.sa_mask);
  action.sa_flags = SA_RESTART;
  for (size_t i = 0; i < FORWARDED_COUNT; i++) sigaction(forwarded[i], &action, NULL);

  // The child starts with default dispositions and nothing blocked, as it
  // would have from launchd.
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  sigset_t defaults;
  sigemptyset(&defaults);
  for (size_t i = 0; i < FORWARDED_COUNT; i++) sigaddset(&defaults, forwarded[i]);
  posix_spawnattr_setsigdefault(&attr, &defaults);
  posix_spawnattr_setsigmask(&attr, &previous);
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK);

  pid_t pid;
  int err = posix_spawn(&pid, argv[1], NULL, &attr, &argv[1], environ);
  posix_spawnattr_destroy(&attr);
  if (err != 0) {
    fprintf(stderr, "hestia launcher: could not start %s: %s\n", argv[1], strerror(err));
    return 127;
  }
  child_pid = pid;
  sigprocmask(SIG_SETMASK, &previous, NULL);

  int status;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) {
      perror("hestia launcher: waitpid");
      return 1;
    }
  }

  if (WIFSIGNALED(status)) {
    int sig = WTERMSIG(status);
    signal(sig, SIG_DFL);
    sigset_t only;
    sigemptyset(&only);
    sigaddset(&only, sig);
    sigprocmask(SIG_UNBLOCK, &only, NULL);
    raise(sig);
    return 128 + sig;
  }
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
