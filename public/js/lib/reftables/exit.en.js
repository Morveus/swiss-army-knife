/* Exit codes, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/reftables.js`).

   Three conventions live side by side, and only the first is universal: what
   `sh` itself guarantees, what a shell reports for a process killed by a
   signal, and the `sysexits.h` table that BSD tools follow and most others
   quietly ignore. */

export default {
  "table": "exit",
  "lang": "en",
  "groups": [
    {
      "id": "shell",
      "rows": [
        { "id": "c0", "code": "0", "name": "Success", "what": "The command did what it was asked. The only value `if` and `&&` treat as true." },
        { "id": "c1", "code": "1", "name": "General error", "what": "The catch-all failure. Says nothing about what went wrong." },
        { "id": "c2", "code": "2", "name": "Misuse of a builtin", "what": "Bad shell syntax, or a builtin called wrongly. Also what `grep` returns on a real error, and `diff` when files differ." },
        { "id": "c126", "code": "126", "name": "Not executable", "what": "The file was found but could not be run: no execute bit, or it is a directory." },
        { "id": "c127", "code": "127", "name": "Command not found", "what": "Nothing by that name in `PATH`. Also what a missing interpreter on the shebang line gives." },
        { "id": "c128", "code": "128", "name": "Invalid argument to exit", "what": "`exit` was given something that is not a number in 0–255." },
        { "id": "c255", "code": "255", "name": "Out of range", "what": "An exit status is taken modulo 256: `exit -1` becomes 255, `exit 256` becomes 0." }
      ]
    },
    {
      "id": "signals",
      "rows": [
        { "id": "s128n", "code": "128+n", "name": "Killed by signal n", "what": "The shell's convention for a process that a signal ended. Subtract 128 to get the signal number." },
        { "id": "s129", "code": "129", "name": "SIGHUP", "what": "The terminal went away, and nothing caught it." },
        { "id": "s130", "code": "130", "name": "SIGINT", "what": "Ctrl+C. The usual sign that a human stopped the command." },
        { "id": "s131", "code": "131", "name": "SIGQUIT", "what": "Ctrl+\\, with a core dump if the limit allows one." },
        { "id": "s134", "code": "134", "name": "SIGABRT", "what": "The program aborted itself: assertion, `abort()`, fatal libc error." },
        { "id": "s136", "code": "136", "name": "SIGFPE", "what": "Arithmetic error, in practice an integer division by zero." },
        { "id": "s137", "code": "137", "name": "SIGKILL", "what": "Killed outright. In a container, almost always the OOM killer or a memory limit." },
        { "id": "s139", "code": "139", "name": "SIGSEGV", "what": "Segmentation fault: invalid memory access." },
        { "id": "s141", "code": "141", "name": "SIGPIPE", "what": "Wrote into a closed pipe. Normal at the left of a `| head`." },
        { "id": "s143", "code": "143", "name": "SIGTERM", "what": "Asked to stop and did not refuse. What `docker stop` and Kubernetes send." }
      ]
    },
    {
      "id": "sysexits",
      "rows": [
        { "id": "ex64", "code": "64", "name": "EX_USAGE", "what": "Wrong command line: unknown option, missing argument." },
        { "id": "ex65", "code": "65", "name": "EX_DATAERR", "what": "The input data is wrong. The user's fault, not the program's." },
        { "id": "ex66", "code": "66", "name": "EX_NOINPUT", "what": "An input file is missing or unreadable." },
        { "id": "ex67", "code": "67", "name": "EX_NOUSER", "what": "The named user does not exist." },
        { "id": "ex68", "code": "68", "name": "EX_NOHOST", "what": "The named host does not exist." },
        { "id": "ex69", "code": "69", "name": "EX_UNAVAILABLE", "what": "A needed service is unavailable. The generic failure of this table." },
        { "id": "ex70", "code": "70", "name": "EX_SOFTWARE", "what": "An internal error: the program contradicted itself." },
        { "id": "ex71", "code": "71", "name": "EX_OSERR", "what": "An operating-system error: `fork` failed, no more process slots." },
        { "id": "ex72", "code": "72", "name": "EX_OSFILE", "what": "A system file is missing or malformed (`/etc/passwd`…)." },
        { "id": "ex73", "code": "73", "name": "EX_CANTCREAT", "what": "An output file could not be created." },
        { "id": "ex74", "code": "74", "name": "EX_IOERR", "what": "An I/O error while reading or writing." },
        { "id": "ex75", "code": "75", "name": "EX_TEMPFAIL", "what": "Temporary failure: retrying later may well work." },
        { "id": "ex76", "code": "76", "name": "EX_PROTOCOL", "what": "The far end broke the protocol." },
        { "id": "ex77", "code": "77", "name": "EX_NOPERM", "what": "Permission denied for the operation, not for a file." },
        { "id": "ex78", "code": "78", "name": "EX_CONFIG", "what": "The configuration is wrong; there is nothing to retry." }
      ]
    }
  ]
};
