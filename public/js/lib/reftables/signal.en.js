/* POSIX signals, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/reftables.js`).

   The numbers are those of Linux on x86/ARM, which are also the ones printed
   by `kill -l` on macOS for the signals both share. A few numbers move on
   other architectures (MIPS, Alpha, SPARC): the name is portable, the number
   is not. `action` is the default disposition — what happens to a process
   that installed no handler. */

export default {
  "table": "signal",
  "lang": "en",
  "groups": [
    {
      "id": "lifecycle",
      "rows": [
        { "id": "sighup", "num": 1, "name": "SIGHUP", "action": "Terminate", "what": "The controlling terminal is gone. Daemons reuse it as « reload your configuration »." },
        { "id": "sigint", "num": 2, "name": "SIGINT", "action": "Terminate", "what": "Interrupt from the keyboard, Ctrl+C. Catchable: this is where you clean up." },
        { "id": "sigquit", "num": 3, "name": "SIGQUIT", "action": "Terminate + core", "what": "Quit from the keyboard, Ctrl+\\. The JVM prints a thread dump instead of dying." },
        { "id": "sigkill", "num": 9, "name": "SIGKILL", "action": "Terminate", "what": "Immediate death. Cannot be caught, blocked or ignored: no cleanup, no flush." },
        { "id": "sigusr1", "num": 10, "name": "SIGUSR1", "action": "Terminate", "what": "Free for the application. nginx reopens its logs on it." },
        { "id": "sigusr2", "num": 12, "name": "SIGUSR2", "action": "Terminate", "what": "Free for the application. nginx starts a new binary on it." },
        { "id": "sigterm", "num": 15, "name": "SIGTERM", "action": "Terminate", "what": "Polite request to stop. What `kill` and `docker stop` send first." },
        { "id": "sigchld", "num": 17, "name": "SIGCHLD", "action": "Ignore", "what": "A child stopped or exited. Ignoring it without reaping leaves zombies behind." }
      ]
    },
    {
      "id": "faults",
      "rows": [
        { "id": "sigill", "num": 4, "name": "SIGILL", "action": "Terminate + core", "what": "Illegal instruction: corrupt code, or a CPU feature the machine lacks." },
        { "id": "sigtrap", "num": 5, "name": "SIGTRAP", "action": "Terminate + core", "what": "Breakpoint reached. This is how a debugger takes control." },
        { "id": "sigabrt", "num": 6, "name": "SIGABRT", "action": "Terminate + core", "what": "The program aborted itself: `abort()`, a failed assertion, a fatal libc error." },
        { "id": "sigbus", "num": 7, "name": "SIGBUS", "action": "Terminate + core", "what": "Bad memory access: misaligned address, or a mapped file that shrank." },
        { "id": "sigfpe", "num": 8, "name": "SIGFPE", "action": "Terminate + core", "what": "Arithmetic error: integer division by zero, overflow. Floats do not raise it." },
        { "id": "sigsegv", "num": 11, "name": "SIGSEGV", "action": "Terminate + core", "what": "Invalid memory access. The null-pointer dereference, and the stack overflow." },
        { "id": "sigstkflt", "num": 16, "name": "SIGSTKFLT", "action": "Terminate", "what": "Coprocessor stack fault. Defined on Linux, never actually raised." },
        { "id": "sigsys", "num": 31, "name": "SIGSYS", "action": "Terminate + core", "what": "Bad system call. What a seccomp filter sends when it refuses one." }
      ]
    },
    {
      "id": "jobs",
      "rows": [
        { "id": "sigcont", "num": 18, "name": "SIGCONT", "action": "Continue", "what": "Resume a stopped process. `fg` and `bg` send it." },
        { "id": "sigstop", "num": 19, "name": "SIGSTOP", "action": "Stop", "what": "Suspend the process. Like SIGKILL, it cannot be caught or ignored." },
        { "id": "sigtstp", "num": 20, "name": "SIGTSTP", "action": "Stop", "what": "Suspend from the keyboard, Ctrl+Z. Catchable, unlike SIGSTOP." },
        { "id": "sigttin", "num": 21, "name": "SIGTTIN", "action": "Stop", "what": "A background job tried to read from the terminal." },
        { "id": "sigttou", "num": 22, "name": "SIGTTOU", "action": "Stop", "what": "A background job tried to write to the terminal, with `tostop` set." }
      ]
    },
    {
      "id": "io",
      "rows": [
        { "id": "sigpipe", "num": 13, "name": "SIGPIPE", "action": "Terminate", "what": "Wrote to a pipe or socket nobody reads. Why `head` kills the command before it." },
        { "id": "sigalrm", "num": 14, "name": "SIGALRM", "action": "Terminate", "what": "The `alarm()` timer fired. The classic timeout." },
        { "id": "sigurg", "num": 23, "name": "SIGURG", "action": "Ignore", "what": "Out-of-band data arrived on a socket." },
        { "id": "sigxcpu", "num": 24, "name": "SIGXCPU", "action": "Terminate + core", "what": "The CPU-time limit was reached (`ulimit -t`)." },
        { "id": "sigxfsz", "num": 25, "name": "SIGXFSZ", "action": "Terminate + core", "what": "The file-size limit was reached (`ulimit -f`)." },
        { "id": "sigvtalrm", "num": 26, "name": "SIGVTALRM", "action": "Terminate", "what": "Virtual timer: counts only the time the process actually ran." },
        { "id": "sigprof", "num": 27, "name": "SIGPROF", "action": "Terminate", "what": "Profiling timer: user time plus system time. Used by sampling profilers." },
        { "id": "sigwinch", "num": 28, "name": "SIGWINCH", "action": "Ignore", "what": "The terminal was resized. How a TUI knows it must redraw." },
        { "id": "sigio", "num": 29, "name": "SIGIO", "action": "Terminate", "what": "A descriptor became ready. Also known as SIGPOLL." },
        { "id": "sigpwr", "num": 30, "name": "SIGPWR", "action": "Terminate", "what": "Power failure. Sent by the UPS daemon before shutting down." }
      ]
    }
  ]
};
