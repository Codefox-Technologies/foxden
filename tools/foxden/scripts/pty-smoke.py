#!/usr/bin/env python3
"""
The pty smoke — the compiled binary driven through a real terminal
(plan §8). Every other test in this tree talks to a fake terminal through
`caps`; this is the one place the alternate buffer, the cursor and the exit
codes are observed as bytes a terminal would receive. Python's `pty` module
because it is on every runner already: no bun or npm dependency, and the
driver stays out of the coverage tree.

Run by scripts/pty-smoke.sh, which builds the binary first:

    python3 scripts/pty-smoke.py dist/foxden-smoke

The environment handed to the binary is minimal on purpose: HOME is a fresh
temp dir (no ~/.config/foxden, no credentials, no saved box) and CI /
GITHUB_ACTIONS are NOT forwarded — with them the binary correctly refuses to
be interactive, and the launcher would never open.

Assertions are on words and on the four control sequences that matter, never
on whole frames: a copy change should not turn this job red.
"""
import fcntl
import os
import pty
import re
import select
import struct
import subprocess
import sys
import tempfile
import termios
import time

TIMEOUT = 10.0
ROWS, COLS = 40, 100
ALT_ON, ALT_OFF = b"\x1b[?1049h", b"\x1b[?1049l"
CURSOR_HIDE, CURSOR_SHOW = b"\x1b[?25l", b"\x1b[?25h"
HUBS = ["setup", "check", "manage", "account"]
# SGR, cursor CSI, OSC and lone escapes — removed before words are matched.
ANSI = re.compile(rb"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]")

BIN = os.path.abspath(sys.argv[1])
HOME = tempfile.mkdtemp(prefix="foxden-pty-")
ENV = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": HOME, "TERM": "xterm-256color", "LANG": "C.UTF-8"}


class Failure(Exception):
    pass


def words(buf: bytes) -> str:
    return ANSI.sub(b"", buf).decode("utf-8", "replace")


class Session:
    """One binary in one pty. `captured` is every byte the terminal saw."""

    latest: "Session | None" = None  # what a failing step dumps

    def __init__(self, *args: str) -> None:
        Session.latest = self
        self.captured = b""
        self.pid, self.fd = pty.fork()
        if self.pid == 0:  # the child: exec, and never return into the driver
            try:
                os.execve(BIN, [BIN, *args], ENV)
            finally:
                os._exit(127)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        self.eof = False

    def _pump(self, wait: float) -> None:
        readable, _, _ = select.select([self.fd], [], [], wait)
        if not readable:
            return
        try:
            chunk = os.read(self.fd, 65536)
        except OSError:  # Linux raises EIO once the child has closed the slave
            chunk = b""
        if chunk:
            self.captured += chunk
        else:
            self.eof = True

    def expect(self, *needles: str, since: int = 0, what: str = "") -> None:
        """Wait until every needle is in the words received after `since`."""
        deadline = time.monotonic() + TIMEOUT
        while time.monotonic() < deadline:
            text = words(self.captured[since:])
            if all(n in text for n in needles):
                return
            if self.eof:
                break
            self._pump(0.1)
        missing = [n for n in needles if n not in words(self.captured[since:])]
        raise Failure(f"{what or 'expect'}: never saw {missing!r}")

    def send(self, keys: str) -> int:
        """Write keys; returns the capture offset for a later `since`."""
        mark = len(self.captured)
        os.write(self.fd, keys.encode("utf-8"))
        return mark

    def wait(self) -> int:
        """Drain to EOF and return the exit code (128+signal if killed)."""
        deadline = time.monotonic() + TIMEOUT
        while not self.eof and time.monotonic() < deadline:
            self._pump(0.1)
        if not self.eof:
            os.kill(self.pid, 9)
            raise Failure("the process did not exit")
        _, status = os.waitpid(self.pid, 0)
        if os.WIFSIGNALED(status):
            return 128 + os.WTERMSIG(status)
        return os.WEXITSTATUS(status)


def check(cond: bool, message: str) -> None:
    if not cond:
        raise Failure(message)


def assert_screen_released(buf: bytes) -> None:
    """(c) The alternate buffer was entered and left, balanced and in order,
    and the cursor shown again after the last time it was hidden."""
    ons, offs = buf.count(ALT_ON), buf.count(ALT_OFF)
    check(ons >= 1, "the alternate screen was never entered")
    check(ons == offs, f"alternate screen entered {ons}x but left {offs}x")
    check(buf.rfind(ALT_ON) < buf.rfind(ALT_OFF), "the last alternate-screen enter has no release after it")
    if CURSOR_HIDE in buf:
        check(buf.rfind(CURSOR_HIDE) < buf.rfind(CURSOR_SHOW), "the cursor was hidden and never shown again")


def step_help() -> None:
    """(a) --help: under 80 lines, exit 0. No pty."""
    run = subprocess.run([BIN, "--help"], env=ENV, capture_output=True, text=True, timeout=TIMEOUT)
    check(run.returncode == 0, f"--help exited {run.returncode}: {run.stderr[:400]!r}")
    # Printed lines, not
    # newlines — console.log adds one after a text that already ends in one.
    lines = len(run.stdout.rstrip("\n").split("\n"))
    check(lines <= 80, f"--help is {lines} lines; the ceiling is 80")
    check("Usage: foxden" in run.stdout, "--help did not print the usage line")


def step_launcher() -> None:
    """(b) root → ? → any key → / termi → esc → q, exit 0. (c) on its bytes.

    The palette offers only rows this state can run; with no box connected
    the box commands are greyed and absent, so the word typed is one that
    runs anywhere — `terminal` — not `doctor`. `--yes` is the guard that skips
    the opener (a bare machine is asked what it wants first; step_opener)."""
    s = Session("--yes")
    s.expect("foxden", *HUBS, what="root screen")
    mark = s.send("?")
    s.expect("leave foxden", "jump to any command", since=mark, what="? overlay")
    mark = s.send("x")
    s.expect("esc quit", since=mark, what="root screen back after the overlay")
    mark = s.send("/")
    s.expect("jump to", since=mark, what="palette")
    mark = s.send("termi")
    # The rows are a function of the search since #2666 (no row matching hands the words to `foxden ask`), and
    # clack draws no match count for those; it also redraws only lines that change, so once `terminal` is the only
    # row it is not sent again. The typed words and the row, with its description, are what the screen shows.
    s.expect("Search: termi", "terminal (what this terminal supports", since=mark, what="palette filtered to terminal")
    mark = s.send("\x1b")
    s.expect("esc quit", since=mark, what="root screen back after the palette")
    s.send("q")
    code = s.wait()
    check(code == 0, f"q at the root exited {code}, expected 0")
    assert_screen_released(s.captured)


def step_interrupt() -> None:
    """(d) ^C at the root: exit 130, and the screen still released."""
    s = Session("--yes")
    s.expect("foxden", *HUBS, what="root screen")
    s.send("\x03")
    code = s.wait()
    check(code == 130, f"^C at the root exited {code}, expected 130")
    assert_screen_released(s.captured)


def step_opener() -> None:
    """(f) Bare `foxden` with nothing set up asks what the person wants before it shows a menu: the five rows, ^C
    leaves with 130 and the screen released."""
    s = Session()
    s.expect("What do you want to do?", "try", "init", "cloud", "connect", "doctor", what="the opener")
    s.send("\x03")
    code = s.wait()
    check(code == 130, f"^C at the opener exited {code}, expected 130")
    assert_screen_released(s.captured)


def step_status_refusal() -> None:
    """(e) `foxden status` on a laptop with no box: exit 3, the refusal card,
    and no alternate-screen bytes — a refusal never claims the terminal."""
    s = Session("status")
    code = s.wait()
    check(code == 3, f"status with no box exited {code}, expected 3")
    text = words(s.captured)
    # The first line differs by platform ("no box is named" on Linux, "this
    # machine is a Mac" on macOS); the fix line is the same everywhere.
    check("foxden status" in text and "foxden connect" in text, "the refusal card did not print")
    check(ALT_ON not in s.captured and ALT_OFF not in s.captured, "a refusal touched the alternate screen")


def main() -> int:
    steps = [
        ("a. --help under 80 lines, exit 0", step_help),
        ("b/c. launcher: ? / palette esc q, exit 0, screen released", step_launcher),
        ("d. ^C at the root, exit 130", step_interrupt),
        ("e. status with no box: exit 3, refusal, no alternate screen", step_status_refusal),
        ("f. bare foxden, nothing set up: the opener first, ^C exit 130", step_opener),
    ]
    failed = 0
    for name, fn in steps:
        Session.latest = None
        try:
            fn()
            print(f"PASS  {name}")
        except Failure as err:
            failed += 1
            print(f"FAIL  {name}: {err}")
            # The captured bytes, escaped, so a red run can be read.
            if Session.latest is not None:
                print("  captured:", repr(Session.latest.captured))
    print(f"pty-smoke: {len(steps) - failed}/{len(steps)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
