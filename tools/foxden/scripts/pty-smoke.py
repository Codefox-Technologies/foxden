#!/usr/bin/env python3
"""
The pty smoke: the compiled binary driven through a real terminal. Every
other test in this tree talks to a fake terminal through `caps`; this is the
one place the questions, the cursor and the exit codes are observed as bytes a
terminal would receive. Python's `pty` module because it is on every runner
already: no bun or npm dependency, and the driver stays out of the coverage
tree.

Run by scripts/pty-smoke.sh, which builds the binary first:

    python3 scripts/pty-smoke.py dist/foxden-smoke

The environment handed to the binary is minimal on purpose: HOME is a fresh
temp dir (no ~/.config/foxden, no saved server) and CI / GITHUB_ACTIONS are
NOT forwarded: with them the binary correctly asks nothing.

Assertions are on words, exit codes and the cursor, never on whole frames: a
copy change should not turn this job red.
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
CURSOR_HIDE, CURSOR_SHOW = b"\x1b[?25l", b"\x1b[?25h"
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


def assert_cursor_back(buf: bytes) -> None:
    """A question hides the cursor; leaving it, however, shows it again."""
    if CURSOR_HIDE in buf:
        check(buf.rfind(CURSOR_HIDE) < buf.rfind(CURSOR_SHOW), "the cursor was hidden and never shown again")


def plain(*args: str) -> subprocess.CompletedProcess:
    """The binary with no terminal at all: what a script gets."""
    return subprocess.run([BIN, *args], env=ENV, capture_output=True, text=True, timeout=TIMEOUT, stdin=subprocess.DEVNULL)


def step_help() -> None:
    """(a) `help` is one screen, and names the commands a person starts with."""
    run = plain("help")
    check(run.returncode == 0, f"help exited {run.returncode}: {run.stderr[:400]!r}")
    lines = len(run.stdout.rstrip("\n").split("\n"))
    check(lines <= 26, f"help is {lines} lines; it is one screen, 26 at most")
    for word in ("foxden install", "foxden status", "foxden update", "foxden backup"):
        check(word in run.stdout, f"help does not name {word}")


def step_first_time() -> None:
    """(b) Bare `foxden` with nothing set up asks which server, and ^C leaves."""
    s = Session()
    s.expect("Foxden runs on a server. Which one?", "A server I already have", "A new one", "show me the demo", what="the first question")
    s.send("\x03")
    code = s.wait()
    check(code == 130, f"^C at the first question exited {code}, expected 130")
    assert_cursor_back(s.captured)


def step_have_a_server() -> None:
    """(c) The next question takes an address, and says when one is not an address."""
    s = Session("status")
    s.expect("Which server is this for?", "A server I already have", what="which server")
    # On Linux "this machine" is offered first.
    s.send("\x1b[B\r" if sys.platform.startswith("linux") else "\r")
    s.expect("The server's address", what="the address")
    mark = s.send("not an address\r")
    s.expect("An address looks like", since=mark, what="a mistyped address")
    s.send("\x03")
    code = s.wait()
    check(code == 130, f"^C at the address exited {code}, expected 130")
    assert_cursor_back(s.captured)


def step_no_terminal() -> None:
    """(d) With nobody to ask, the same command refuses with the way on: exit 3."""
    run = plain("status")
    check(run.returncode == 3, f"status with no server and no terminal exited {run.returncode}, expected 3")
    check("foxden server add" in run.stderr, "the refusal does not say how to name a server")


def step_words() -> None:
    """(e) A word from before still answers, and an unknown one is met with the closest."""
    old = plain("list", "--json")
    check(old.returncode == 0 and '"ok":true' in old.stdout, f"`list --json` exited {old.returncode}: {old.stdout[:200]!r}")
    unknown = plain("stauts")
    check(unknown.returncode == 2 and "foxden status" in unknown.stderr, f"`stauts` exited {unknown.returncode}: {unknown.stderr[:200]!r}")


def main() -> int:
    steps = [
        ("a. help is one screen, exit 0", step_help),
        ("b. bare foxden, nothing set up: which server, ^C exit 130", step_first_time),
        ("c. status with no server: asks for its address, ^C exit 130", step_have_a_server),
        ("d. status with nobody to ask: exit 3, and the way on", step_no_terminal),
        ("e. old words answer, a typo is met with the closest word", step_words),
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
