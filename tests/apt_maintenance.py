"""Offline checks for the root APT/DNF maintenance hooks, permission probe and worker path.

Runs disposable Ubuntu containers with mock package managers and sudo; no network,
host mounts or real packages are touched.
"""
from contextlib import contextmanager
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"
BASE = "/opt/komari/patchkit"
RUN = BASE + "/run"
STATUS = RUN + "/status"
LOCK = RUN + "/lock"
WORKER = "/opt/komari/patchkit-agent"
TASK = "0123456789012345"
STAGES = {"starting", "downloading", "installing", "configuring", "finished"}


def check(condition, message, *context):
    if not condition:
        raise RuntimeError(message + ("\n" + "\n".join(map(str, context)) if context else ""))


def docker(*args, input=None, timeout=120):
    data = input.encode("utf-8") if isinstance(input, str) else input
    result = subprocess.run(["docker", *args], input=data, capture_output=True, timeout=timeout)
    return subprocess.CompletedProcess(result.args, result.returncode,
                                       result.stdout.decode("utf-8", "replace"),
                                       result.stderr.decode("utf-8", "replace"))


def put(container, path, content, mode="644"):
    data = content.encode("utf-8") if isinstance(content, str) else content
    result = docker("exec", "-i", container, "sh", "-c",
                    f"cat > {path} && chmod {mode} {path}", input=data)
    check(result.returncode == 0, f"write {path} failed", result.stderr)


def read(container, path):
    return docker("exec", container, "cat", path).stdout


def try_read(container, path):
    result = docker("exec", container, "cat", path)
    return result.stdout if result.returncode == 0 else None


def exists(container, path):
    return docker("exec", container, "test", "-e", path).returncode == 0


def stat(container, path):
    return docker("exec", container, "stat", "-c", "%u:%g:%a", path).stdout.strip()


def entries(container, path):
    return docker("exec", container, "sh", "-c", f"ls -A {path} 2>/dev/null || :").stdout.splitlines()


@contextmanager
def ubuntu():
    image = "ubuntu:24.04"
    container = docker("run", "-d", "--network", "none", "--platform", "linux/amd64",
                       image, "sleep", "300").stdout.strip()
    check(container, "could not start ubuntu container")
    try:
        docker("exec", container, "mkdir", "-p", "/run", "/usr/local/bin")
        docker("cp", str(SCRIPTS), container + ":/run/scripts")
        yield container
    finally:
        docker("rm", "-f", container)


def helper(container, name, *args, input=None, user=None, env=()):
    cmd = ["exec"]
    if input is not None:
        cmd.append("-i")
    if user:
        cmd += ["--user", user]
    for item in env:
        cmd += ["-e", item]
    cmd += [container, "sh", "/run/scripts/" + name, *args]
    return docker(*cmd, input=input)


def parse_status(container):
    raw = read(container, STATUS)
    lines = raw.splitlines()
    check(len(lines) >= 2, "status has no events", repr(raw))
    header = lines[0].split(" ")
    check(len(header) == 6, "bad status header", repr(raw))
    task, action, package, started, rc, pid = header
    check(started.isdecimal() and int(started) > 0, "bad started", header)
    check(rc == "-1" or (rc.isdecimal() and 0 <= int(rc) <= 255), "bad rc", header)
    check(pid.isdecimal() and int(pid) > 0, "bad pid", header)
    events = []
    previous = -1
    for line in lines[1:]:
        fields = line.split(" ")
        check(len(fields) == 4, "bad event line", repr(line), repr(raw))
        at, stage, progress, name = fields
        check(at.isdecimal() and int(at) >= previous, "non-monotonic event time", repr(raw))
        previous = int(at)
        check(stage in STAGES, "bad stage", stage)
        check(progress == "-1" or (progress.isdecimal() and 0 <= int(progress) <= 100),
              "bad progress", progress)
        check(name == "-" or (2 <= len(name) <= 255 and name[0].isalnum()
                              and name[-1].isalnum() or name.endswith("+")),
              "bad event package", name)
        events.append({"at": int(at), "stage": stage, "progress": int(progress), "name": name})
    return {"task": task, "action": action, "package": package, "started": int(started),
            "rc": int(rc), "pid": int(pid), "events": events, "raw": raw}


def verify_status(container, action, package, rc, stages=()):
    check(stat(container, BASE) == "0:0:755", f"base mode {stat(container, BASE)}")
    check(stat(container, RUN) == "0:0:755", f"run mode {stat(container, RUN)}")
    check(stat(container, STATUS) == "0:0:644", f"status mode {stat(container, STATUS)}")
    check(stat(container, LOCK) == "0:0:600", f"lock mode {stat(container, LOCK)}")
    check(entries(container, RUN) == ["lock", "status"], f"run leftovers: {entries(container, RUN)}")
    check(entries(container, BASE) == ["run"], f"base leftovers: {entries(container, BASE)}")
    parsed = parse_status(container)
    check(parsed["action"] == action and parsed["package"] == package and parsed["rc"] == rc,
          "unexpected status header", parsed)
    first, last = parsed["events"][0], parsed["events"][-1]
    check(first["stage"] == "starting" and first["progress"] == -1 and first["name"] == "-",
          "missing starting event", parsed)
    expected_progress = 100 if rc == 0 else -1
    check(last["stage"] == "finished" and last["progress"] == expected_progress and last["name"] == "-",
          "missing finished event", parsed)
    seen = {event["stage"] for event in parsed["events"]}
    for stage in stages:
        check(stage in seen, f"missing {stage} event", parsed)
    return parsed


APT_GET = r"""#!/bin/sh
{
    printf 'apt-get'
    for a in "$@"; do printf ' <%s>' "$a"; done
    printf '\n'
} >> /tmp/apt-calls.log
if [ -f /run/apt-sleep ]; then sleep "$(cat /run/apt-sleep)"; fi
if [ -f /run/apt-fd3 ]; then
    printf 'dlstatus:Retrieving:50:file\n' >&3
    printf 'pmstatus:pkfixture-a:25:Unpacking pkfixture-a\n' >&3
    printf 'pmstatus:pkfixture-a:75:Setting up pkfixture-a\n' >&3
    printf 'pmstatus:dpkg-exec:90:Setting up dpkg\n' >&3
fi
echo 'RAW-APT-STDOUT'
echo 'RAW-APT-STDERR' >&2
if [ -f /run/apt-fail ]; then exit "$(cat /run/apt-fail)"; fi
exit 0
"""
DPKG_QUERY = r"""#!/bin/sh
{
    printf 'dpkg-query'
    for a in "$@"; do printf ' <%s>' "$a"; done
    printf '\n'
} >> /tmp/apt-calls.log
for a in "$@"; do last=$a; done
name=${last%%:*}
if [ -f /run/installed-packages ] && grep -Fxq -- "$name" /run/installed-packages; then
    printf 'installed 1\n'
    exit 0
fi
exit 1
"""
DPKG_DEB = r"""#!/bin/sh
{
    printf 'dpkg-deb'
    for a in "$@"; do printf ' <%s>' "$a"; done
    printf '\n'
} >> /tmp/apt-calls.log
field=$3
case "$field" in
    Package) cat /run/deb-package 2>/dev/null || echo pkfixture-a ;;
    Architecture) cat /run/deb-arch 2>/dev/null || echo amd64 ;;
    Version) cat /run/deb-version 2>/dev/null || echo 2 ;;
    *) exit 2 ;;
esac
"""
DPKG = r"""#!/bin/sh
{
    printf 'dpkg'
    for a in "$@"; do printf ' <%s>' "$a"; done
    printf '\n'
} >> /tmp/apt-calls.log
if [ "$1" = --compare-versions ]; then
    rc=0
    [ -f /run/dpkg-compare-rc ] && rc=$(cat /run/dpkg-compare-rc)
    exit "$rc"
fi
exit 0
"""

DNF = r"""#!/bin/sh
name=${0##*/}
{
    printf '%s' "$name"
    for a in "$@"; do printf ' <%s>' "$a"; done
    printf '\n'
} >> /tmp/dnf-calls.log
if [ -f /run/dnf-sleep ]; then sleep "$(cat /run/dnf-sleep)"; fi
echo 'RAW-DNF-STDOUT'
echo 'RAW-DNF-STDERR' >&2
if [ -f /run/dnf-fail ]; then exit "$(cat /run/dnf-fail)"; fi
exit 0
"""
RPM = r"""#!/bin/sh
{
    printf 'rpm'
    for a in "$@"; do printf ' <%s>' "$a"; done
    printf '\n'
} >> /tmp/dnf-calls.log
if [ "$1" = -q ]; then
    pkg=$3
    if [ -f /run/rpm-installed ] && grep -Fxq -- "$pkg" /run/rpm-installed; then exit 0; fi
    exit 1
fi
exit 1
"""


def install_apt_fakes(container):
    put(container, "/usr/bin/apt-get", APT_GET, "755")
    put(container, "/usr/bin/dpkg-query", DPKG_QUERY, "755")
    put(container, "/usr/bin/dpkg-deb", DPKG_DEB, "755")
    put(container, "/usr/bin/dpkg", DPKG, "755")
    put(container, "/run/installed-packages", "pkfixture-a\n")
    put(container, "/run/deb-package", "pkfixture-a\n")
    put(container, "/run/deb-arch", "amd64\n")
    put(container, "/run/deb-version", "2\n")


def install_dnf_fakes(container):
    put(container, "/usr/bin/dnf5", DNF, "755")
    put(container, "/usr/bin/dnf", DNF, "755")
    put(container, "/usr/bin/rpm", RPM, "755")
    put(container, "/run/rpm-installed", "pkfixture-a\n")


def calls(container, path):
    text = try_read(container, path)
    return text.splitlines() if text else []


def clear(container, *paths):
    for path in paths:
        docker("exec", container, "rm", "-f", path)


def test_apt_helpers():
    with ubuntu() as c:
        install_apt_fakes(c)
        put(c, "/run/apt-fd3", "1\n")
        result = helper(c, "apt-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "apt update failed or leaked output", result.returncode, result.stdout, result.stderr)
        status = verify_status(c, "update", "-", 0,
                               ("downloading", "installing", "configuring"))
        check("RAW-APT" not in status["raw"], "apt raw output leaked into status", status["raw"])
        apt_calls = calls(c, "/tmp/apt-calls.log")
        check(apt_calls == ["apt-get <-o> <APT::Status-Fd=3> <update> <--error-on=any>"],
              "unexpected apt update arguments", apt_calls)
        names = [event["name"] for event in status["events"]]
        check("pkfixture-a" in names and "-" in names, "missing apt progress packages", status)

        clear(c, "/tmp/apt-calls.log")
        result = helper(c, "apt-maintenance.sh", "upgrade", input=TASK + "\n")
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "apt upgrade failed or leaked output", result.returncode, result.stdout, result.stderr)
        verify_status(c, "upgrade", "-", 0, ("downloading", "installing", "configuring"))
        line = next(line for line in calls(c, "/tmp/apt-calls.log") if line.startswith("apt-get "))
        for expected in ("apt-get <-o> <APT::Status-Fd=3> <upgrade> <-y> <--no-remove> <--no-install-recommends>",
                         "<-o> <APT::Get::allow-downgrades=false>",
                         "<-o> <APT::Get::allow-change-held-packages=false>",
                         "<-o> <APT::Get::AllowUnauthenticated=false>",
                         "<-o> <DPkg::Options::=--refuse-downgrade>",
                         "<-o> <DPkg::Pre-Install-Pkgs::=/opt/komari/patchkit/apt-maintenance verify>"):
            check(expected in line, f"missing apt upgrade option {expected}", line)

        clear(c, "/tmp/apt-calls.log")
        result = helper(c, "apt-maintenance.sh", "upgrade-package",
                        input="pkfixture-a\n" + TASK + "\n")
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "apt upgrade-package failed or leaked output", result.returncode, result.stdout, result.stderr)
        status = verify_status(c, "upgrade-package", "pkfixture-a", 0,
                               ("downloading", "installing", "configuring"))
        check(all(event["name"] in ("-", "pkfixture-a") for event in status["events"]),
              "unexpected package in event", status)
        line = next(line for line in calls(c, "/tmp/apt-calls.log") if line.startswith("apt-get "))
        check("apt-get <-o> <APT::Status-Fd=3> <install> <--only-upgrade> <pkfixture-a> <-y>" in line,
              "unexpected apt upgrade-package arguments", line)
        check("<DPkg::Pre-Install-Pkgs::=/opt/komari/patchkit/apt-maintenance verify>" in line,
              "missing Pre-Install hook", line)

        put(c, "/run/apt-fail", "42\n")
        clear(c, "/tmp/apt-calls.log")
        result = helper(c, "apt-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 42, "apt failure exit code lost", result.returncode, result.stdout, result.stderr)
        check("RAW-APT" not in result.stdout and "RAW-APT" not in result.stderr,
              "apt raw output leaked to terminal", result.stdout, result.stderr)
        status = verify_status(c, "update", "-", 42)
        check("RAW-APT" not in status["raw"], "apt raw output leaked into failed status", status["raw"])
        clear(c, "/run/apt-fail")

        clear(c, "/tmp/apt-calls.log")
        result = helper(c, "apt-maintenance.sh", "upgrade-package",
                        input="pkfixture-missing\n" + TASK + "\n")
        check(result.returncode == 1 and "Package is not installed" in result.stderr,
              "missing package accepted", result.returncode, result.stderr)
        status = verify_status(c, "upgrade-package", "pkfixture-missing", 1)
        check([line for line in calls(c, "/tmp/apt-calls.log") if line.startswith("apt-get ")] == [],
              "apt ran for a missing package")

        # Invalid actions, package names and task IDs must not replace the snapshot.
        before = read(c, STATUS)
        for args, text, message in [
                (("nonsense",), None, "Unknown maintenance command"),
                (("upgrade-package",), "Bad;Name\n", "Invalid package name"),
                (("upgrade-package",), "", "Missing package name"),
                (("upgrade",), "not-a-task\n", "Invalid task ID")]:
            result = helper(c, "apt-maintenance.sh", *args, input=text)
            check(result.returncode == 1 and message in result.stderr,
                  f"invalid apt input not rejected: {message}", result.returncode, result.stderr)
            check(read(c, STATUS) == before, f"invalid apt input changed status: {message}")
        result = helper(c, "apt-maintenance.sh", "update", user="65534:65534", input=TASK + "\n")
        check(result.returncode == 1 and "Expected a privileged maintenance command" in result.stderr,
              "apt helper ran as non-root", result.returncode, result.stderr)
        check(read(c, STATUS) == before, "non-root apt call changed status")

        # verify hook: installed upgrade, target pin, dependency block and downgrade block.
        clear(c, "/tmp/apt-calls.log")
        before = read(c, STATUS)
        result = helper(c, "apt-maintenance.sh", "verify", input="/run/deb-fake.deb\n",
                        env=("PATCHKIT_TARGET=",))
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "apt verify rejected a valid upgrade", result.returncode, result.stdout, result.stderr)
        check(read(c, STATUS) == before, "apt verify changed status")
        verify_calls = calls(c, "/tmp/apt-calls.log")
        check(any("dpkg-query <-W>" in line and "<pkfixture-a:amd64>" in line for line in verify_calls),
              "apt verify did not check installed package", verify_calls)
        check(any("dpkg <--compare-versions> <2> <gt> <1>" in line for line in verify_calls),
              "apt verify did not compare versions", verify_calls)
        result = helper(c, "apt-maintenance.sh", "verify", input="/run/deb-fake.deb\n",
                        env=("PATCHKIT_TARGET=other",))
        check(result.returncode == 1 and "would change another package" in result.stderr,
              "apt verify ignored target pin", result.returncode, result.stderr)
        put(c, "/run/installed-packages", "other\n")
        result = helper(c, "apt-maintenance.sh", "verify", input="/run/deb-fake.deb\n",
                        env=("PATCHKIT_TARGET=",))
        check(result.returncode == 1 and "New packages are not allowed" in result.stderr,
              "apt verify allowed a new package", result.returncode, result.stderr)
        put(c, "/run/installed-packages", "pkfixture-a\n")
        put(c, "/run/dpkg-compare-rc", "1\n")
        result = helper(c, "apt-maintenance.sh", "verify", input="/run/deb-fake.deb\n",
                        env=("PATCHKIT_TARGET=",))
        check(result.returncode == 1 and "Downgrades and reinstalls are not allowed" in result.stderr,
              "apt verify allowed a downgrade", result.returncode, result.stderr)
        clear(c, "/run/dpkg-compare-rc")
        check(read(c, STATUS) == before, "rejected apt verify changed status")

        # Status directory and base tampering are rejected.
        docker("exec", c, "mv", RUN, RUN + ".real")
        docker("exec", c, "ln", "-s", RUN + ".real", RUN)
        result = helper(c, "apt-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 1 and "Untrusted status directory" in result.stderr,
              "apt accepted a symlink status directory", result.returncode, result.stderr)
        docker("exec", c, "sh", "-ec", f"unlink {RUN}; mv {RUN}.real {RUN}")
        for command, restore in [("chmod 0777 " + RUN, "chmod 0755 " + RUN),
                                 ("chown 65534 " + RUN, "chown 0 " + RUN),
                                 ("chmod 0777 " + BASE, "chmod 0755 " + BASE)]:
            docker("exec", c, "sh", "-ec", command)
            result = helper(c, "apt-maintenance.sh", "update", input=TASK + "\n")
            check(result.returncode == 1 and "Untrusted status directory" in result.stderr,
                  f"apt accepted untrusted path ({command})", result.returncode, result.stderr)
            docker("exec", c, "sh", "-ec", restore)

        # A running task holds the lock and publishes a running snapshot.
        before = read(c, STATUS)
        put(c, "/run/apt-sleep", "2\n")
        process = subprocess.Popen(["docker", "exec", c, "sh", "/run/scripts/apt-maintenance.sh", "update"],
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True)
        try:
            deadline = time.time() + 10
            running = None
            while time.time() < deadline:
                raw = try_read(c, STATUS)
                if raw and raw != before and raw.splitlines()[0].split(" ")[4] == "-1":
                    running = parse_status(c)
                    break
                time.sleep(0.05)
            check(running is not None and running["events"][0]["stage"] == "starting",
                  "APT task never published a running snapshot", try_read(c, STATUS))
            result = helper(c, "apt-maintenance.sh", "update", input=TASK + "\n")
            check(result.returncode == 1 and "Maintenance already running" in result.stderr,
                  "concurrent APT task was not rejected", result.returncode, result.stderr)
            check(parse_status(c)["task"] == running["task"], "concurrent task overwrote running status")
            out, err = process.communicate(timeout=20)
            check(process.returncode == 0 and out == "" and err == "",
                  "running APT task failed", process.returncode, out, err)
        finally:
            if process.poll() is None:
                process.kill()
            clear(c, "/run/apt-sleep")
        verify_status(c, "update", "-", 0)
        print("PASS: apt-maintenance status, arguments, verify hook, failures, lock and directory checks", flush=True)


def test_dnf_helpers():
    with ubuntu() as c:
        install_dnf_fakes(c)
        result = helper(c, "dnf-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "dnf update failed or leaked output", result.returncode, result.stdout, result.stderr)
        status = verify_status(c, "update", "-", 0, ("downloading",))
        check("RAW-DNF" not in status["raw"], "dnf raw output leaked into status", status["raw"])
        dnf_calls = calls(c, "/tmp/dnf-calls.log")
        check(dnf_calls == ["dnf5 <--refresh> <makecache>"], "dnf5 update arguments", dnf_calls)

        clear(c, "/tmp/dnf-calls.log")
        result = helper(c, "dnf-maintenance.sh", "upgrade", input=TASK + "\n")
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "dnf upgrade failed or leaked output", result.returncode, result.stdout, result.stderr)
        verify_status(c, "upgrade", "-", 0, ("installing",))
        check(calls(c, "/tmp/dnf-calls.log") == ["dnf5 <-y> <upgrade>"], "dnf5 upgrade arguments")

        clear(c, "/tmp/dnf-calls.log")
        result = helper(c, "dnf-maintenance.sh", "upgrade-package", input="pkfixture-a\n" + TASK + "\n")
        check(result.returncode == 0 and result.stdout == "" and result.stderr == "",
              "dnf upgrade-package failed or leaked output", result.returncode, result.stdout, result.stderr)
        status = verify_status(c, "upgrade-package", "pkfixture-a", 0, ("installing",))
        check(any(event["name"] == "pkfixture-a" for event in status["events"]),
              "dnf upgrade-package event missing package", status)
        check(calls(c, "/tmp/dnf-calls.log") == ["rpm <-q> <--> <pkfixture-a>",
                                                 "dnf5 <-y> <upgrade> <pkfixture-a>"],
              "dnf upgrade-package arguments", calls(c, "/tmp/dnf-calls.log"))

        clear(c, "/tmp/dnf-calls.log")
        docker("exec", c, "mv", "/usr/bin/dnf5", "/run/dnf5.real")
        result = helper(c, "dnf-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 0, "dnf fallback failed", result.returncode, result.stderr)
        check(calls(c, "/tmp/dnf-calls.log") == ["dnf <--refresh> <makecache>"],
              "dnf fallback arguments", calls(c, "/tmp/dnf-calls.log"))
        docker("exec", c, "mv", "/run/dnf5.real", "/usr/bin/dnf5")

        clear(c, "/tmp/dnf-calls.log")
        docker("exec", c, "mv", "/usr/bin/dnf5", "/run/dnf5.real")
        docker("exec", c, "mv", "/usr/bin/dnf", "/run/dnf.real")
        result = helper(c, "dnf-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 1 and "Missing dnf5 or dnf" in result.stderr,
              "missing dnf tools not rejected", result.returncode, result.stderr)
        status = verify_status(c, "update", "-", 1)
        check([event["stage"] for event in status["events"]] == ["starting", "finished"],
              "missing dnf tool status", status)
        docker("exec", c, "mv", "/run/dnf5.real", "/usr/bin/dnf5")
        docker("exec", c, "mv", "/run/dnf.real", "/usr/bin/dnf")

        clear(c, "/tmp/dnf-calls.log")
        result = helper(c, "dnf-maintenance.sh", "upgrade-package",
                        input="pkfixture-missing\n" + TASK + "\n")
        check(result.returncode == 1 and "Package is not installed" in result.stderr,
              "missing rpm package accepted", result.returncode, result.stderr)
        status = verify_status(c, "upgrade-package", "pkfixture-missing", 1)
        check([event["stage"] for event in status["events"]] == ["starting", "finished"],
              "missing package status", status)
        check(calls(c, "/tmp/dnf-calls.log") == ["rpm <-q> <--> <pkfixture-missing>"],
              "dnf ran for a missing package", calls(c, "/tmp/dnf-calls.log"))

        before = read(c, STATUS)
        for args, text, message in [
                (("verify",), None, "Unknown maintenance command"),
                (("upgrade-package",), "Bad;Name\n", "Invalid package name"),
                (("upgrade-package",), "", "Missing package name"),
                (("upgrade",), "not-a-task\n", "Invalid task ID")]:
            result = helper(c, "dnf-maintenance.sh", *args, input=text)
            check(result.returncode == 1 and message in result.stderr,
                  f"invalid dnf input not rejected: {message}", result.returncode, result.stderr)
            check(read(c, STATUS) == before, f"invalid dnf input changed status: {message}")
        result = helper(c, "dnf-maintenance.sh", "update", user="65534:65534", input=TASK + "\n")
        check(result.returncode == 1 and "Expected a privileged maintenance command" in result.stderr,
              "dnf helper ran as non-root", result.returncode, result.stderr)
        check(read(c, STATUS) == before, "non-root dnf call changed status")

        put(c, "/run/dnf-fail", "42\n")
        result = helper(c, "dnf-maintenance.sh", "upgrade", input=TASK + "\n")
        check(result.returncode == 42, "dnf failure exit code lost", result.returncode, result.stdout, result.stderr)
        check("RAW-DNF" not in result.stdout and "RAW-DNF" not in result.stderr,
              "dnf raw output leaked to terminal", result.stdout, result.stderr)
        status = verify_status(c, "upgrade", "-", 42, ("installing",))
        check("RAW-DNF" not in status["raw"], "dnf raw output leaked into failed status", status["raw"])
        clear(c, "/run/dnf-fail")

        docker("exec", c, "mv", RUN, RUN + ".real")
        docker("exec", c, "ln", "-s", RUN + ".real", RUN)
        result = helper(c, "dnf-maintenance.sh", "update", input=TASK + "\n")
        check(result.returncode == 1 and "Untrusted status directory" in result.stderr,
              "dnf accepted a symlink status directory", result.returncode, result.stderr)
        docker("exec", c, "sh", "-ec", f"unlink {RUN}; mv {RUN}.real {RUN}")
        for command, restore in [("chmod 0777 " + RUN, "chmod 0755 " + RUN),
                                 ("chown 65534 " + RUN, "chown 0 " + RUN),
                                 ("chmod 0777 " + BASE, "chmod 0755 " + BASE)]:
            docker("exec", c, "sh", "-ec", command)
            result = helper(c, "dnf-maintenance.sh", "update", input=TASK + "\n")
            check(result.returncode == 1 and "Untrusted status directory" in result.stderr,
                  f"dnf accepted untrusted path ({command})", result.returncode, result.stderr)
            docker("exec", c, "sh", "-ec", restore)

        before = read(c, STATUS)
        put(c, "/run/dnf-sleep", "2\n")
        process = subprocess.Popen(["docker", "exec", c, "sh", "/run/scripts/dnf-maintenance.sh", "update"],
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True)
        try:
            deadline = time.time() + 10
            running = None
            while time.time() < deadline:
                raw = try_read(c, STATUS)
                if raw and raw != before and raw.splitlines()[0].split(" ")[4] == "-1":
                    running = parse_status(c)
                    break
                time.sleep(0.05)
            check(running is not None and running["events"][0]["stage"] == "starting",
                  "DNF task never published a running snapshot", try_read(c, STATUS))
            result = helper(c, "dnf-maintenance.sh", "update", input=TASK + "\n")
            check(result.returncode == 1 and "Maintenance already running" in result.stderr,
                  "concurrent DNF task was not rejected", result.returncode, result.stderr)
            check(parse_status(c)["task"] == running["task"], "concurrent task overwrote running status")
            out, err = process.communicate(timeout=20)
            check(process.returncode == 0 and out == "" and err == "",
                  "running DNF task failed", process.returncode, out, err)
        finally:
            if process.poll() is None:
                process.kill()
            clear(c, "/run/dnf-sleep")
        verify_status(c, "update", "-", 0)
        print("PASS: dnf-maintenance commands, fallback, status, failures, lock and directory checks", flush=True)


SUDO = r"""#!/bin/sh
printf '%s %s\n' "$7" "$8" >> /tmp/sudo.log
[ -f /run/policy-map ] || exit 1
while read -r target action state; do
    [ "$target" = "$7" ] && [ "$action" = "$8" ] || continue
    case "$state" in
        allowed) printf '%s %s\n' "$7" "$8"; exit 0 ;;
        denied) exit 1 ;;
        password) echo 'sudo: a password is required' >&2; exit 1 ;;
        timeout) exit 124 ;;
        malformed) echo 'private sudoers details'; exit 0 ;;
        *) exit 2 ;;
    esac
done < /run/policy-map
exit 1
"""


def probe(container, user=None, agent=False):
    command = ["exec"] + (["--user", user] if user else []) + [container, "sh", "/run/scripts/permissions.sh"]
    if agent:
        command.append("--agent")
    return docker(*command)


def frame(result, uid, update, upgrade, status):
    check(result.stdout.strip() == f"PATCHKIT-PERMISSIONS/1 {uid} {update} {upgrade}",
          "unexpected permission frame", result.stdout, result.stderr)
    check(result.returncode == status, "unexpected permission status", result.returncode, result.stderr)


def set_policy(container, lines):
    put(container, "/run/policy-map", "".join(f"{target} {action} {state}\n" for target, action, state in lines))
    clear(container, "/tmp/sudo.log")


def sudo_calls(container):
    return calls(container, "/tmp/sudo.log")


def test_permissions_probe():
    with ubuntu() as c:
        put(c, "/usr/bin/apt", "#!/bin/sh\nexit 99\n", "755")
        put(c, "/usr/bin/apt-get", "#!/bin/sh\nexit 99\n", "755")
        put(c, "/usr/bin/dnf5", "#!/bin/sh\nexit 99\n", "755")
        put(c, "/usr/bin/dnf", "#!/bin/sh\nexit 99\n", "755")
        put(c, "/usr/bin/sudo", SUDO, "755")
        docker("exec", c, "mkdir", "-p", BASE)
        docker("exec", c, "chmod", "0755", BASE)
        for name in ("apt-maintenance", "dnf-maintenance"):
            put(c, BASE + "/" + name, "#!/bin/sh\nexit 99\n", "755")
        docker("exec", c, "useradd", "-M", "-u", "15151", "patchkitprobe")

        # Root sees the high-privilege identity without inspecting helpers.
        set_policy(c, [])
        frame(probe(c), 0, "root", "root", 0)
        check(sudo_calls(c) == [], "root probe ran sudo")
        check("[WARN][ROOT_EXECUTION]" in probe(c).stderr, "missing root warning")

        # APT: helper grants both operations.
        set_policy(c, [(BASE + "/apt-maintenance", "update", "allowed"),
                       (BASE + "/apt-maintenance", "upgrade", "allowed"),
                       (BASE + "/apt-maintenance", "upgrade-package", "allowed")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "managed", "managed", 0)
        check("[INFO][MANAGED] update" in result.stderr and "[INFO][MANAGED] upgrade" in result.stderr,
              "missing apt managed diagnostics", result.stderr)
        check(sudo_calls(c) == [BASE + "/apt-maintenance update",
                                BASE + "/apt-maintenance upgrade",
                                BASE + "/apt-maintenance upgrade-package"],
              "unexpected apt helper policy checks", sudo_calls(c))

        # APT: helper covers update, native fallback covers upgrade.
        set_policy(c, [(BASE + "/apt-maintenance", "update", "allowed"),
                       (BASE + "/apt-maintenance", "upgrade", "denied"),
                       (BASE + "/apt-maintenance", "upgrade-package", "denied"),
                       ("/usr/bin/apt", "upgrade", "denied")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "managed", "denied", 1)
        check("[INFO][MANAGED] update" in result.stderr
              and "[ERROR][APT_PERMISSION_DENIED] upgrade" in result.stderr,
              "missing apt mixed diagnostics", result.stderr)
        check(sudo_calls(c) == [BASE + "/apt-maintenance update",
                                BASE + "/apt-maintenance upgrade",
                                BASE + "/apt-maintenance upgrade-package",
                                "/usr/bin/apt upgrade"],
              "unexpected apt fallback checks", sudo_calls(c))

        # APT: native rules only, plus unknown and --agent behavior.
        docker("exec", c, "rm", "-f", BASE + "/apt-maintenance")
        set_policy(c, [("/usr/bin/apt", "update", "allowed"), ("/usr/bin/apt", "upgrade", "allowed")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "allowed", "allowed", 0)
        check("[WARN][DIRECT_APT] update" in result.stderr and "[WARN][DIRECT_APT] upgrade" in result.stderr,
              "missing direct apt warnings", result.stderr)
        check(sudo_calls(c) == ["/usr/bin/apt update", "/usr/bin/apt upgrade"], "unexpected apt native checks")
        set_policy(c, [("/usr/bin/apt", "update", "password"), ("/usr/bin/apt", "upgrade", "malformed")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "unknown", "unknown", 0)
        check("[WARN][APT_PERMISSION_UNKNOWN] update" in result.stderr, "missing unknown warning", result.stderr)
        set_policy(c, [("/usr/bin/apt", "update", "denied"), ("/usr/bin/apt", "upgrade", "denied")])
        result = probe(c, "15151:15151", agent=True)
        frame(result, 15151, "denied", "denied", 0)
        check("[ERROR][APT_PERMISSION_DENIED] update" in result.stderr, "missing agent denial", result.stderr)

        # Missing sudo and missing package managers.
        docker("exec", c, "mv", "/usr/bin/sudo", "/run/sudo.real")
        result = probe(c, "15151:15151")
        frame(result, 15151, "no_sudo", "no_sudo", 1)
        check("[ERROR][SUDO_MISSING]" in result.stderr, "missing sudo diagnostic", result.stderr)
        docker("exec", c, "mv", "/run/sudo.real", "/usr/bin/sudo")

        docker("exec", c, "mv", "/usr/bin/apt", "/run/apt.real")
        docker("exec", c, "mv", "/usr/bin/apt-get", "/run/apt-get.real")
        docker("exec", c, "mv", "/usr/bin/dnf5", "/run/dnf5.real")
        docker("exec", c, "mv", "/usr/bin/dnf", "/run/dnf.real")
        set_policy(c, [])
        result = probe(c, "15151:15151")
        frame(result, 15151, "no_apt", "no_apt", 1)
        check("[ERROR][APT_MISSING]" in result.stderr, "missing manager diagnostic", result.stderr)
        docker("exec", c, "mv", "/run/dnf5.real", "/usr/bin/dnf5")
        docker("exec", c, "mv", "/run/dnf.real", "/usr/bin/dnf")

        # DNF: helper grants both operations, never not_applicable.
        set_policy(c, [(BASE + "/dnf-maintenance", "update", "allowed"),
                       (BASE + "/dnf-maintenance", "upgrade", "allowed"),
                       (BASE + "/dnf-maintenance", "upgrade-package", "allowed")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "managed", "managed", 0)
        check("[INFO][MANAGED] update" in result.stderr and "[INFO][MANAGED] upgrade" in result.stderr,
              "missing dnf managed diagnostics", result.stderr)
        check(sudo_calls(c) == [BASE + "/dnf-maintenance update",
                                BASE + "/dnf-maintenance upgrade",
                                BASE + "/dnf-maintenance upgrade-package"],
              "unexpected dnf helper policy checks", sudo_calls(c))

        # DNF: helper update, native dnf5 upgrade.
        set_policy(c, [(BASE + "/dnf-maintenance", "update", "allowed"),
                       (BASE + "/dnf-maintenance", "upgrade", "denied"),
                       (BASE + "/dnf-maintenance", "upgrade-package", "denied"),
                       ("/usr/bin/dnf5", "makecache", "allowed"),
                       ("/usr/bin/dnf5", "upgrade", "allowed")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "managed", "allowed", 0)
        check("[WARN][DIRECT_APT] upgrade" in result.stderr, "missing dnf direct warning", result.stderr)
        check(sudo_calls(c) == [BASE + "/dnf-maintenance update",
                                BASE + "/dnf-maintenance upgrade",
                                BASE + "/dnf-maintenance upgrade-package",
                                "/usr/bin/dnf5 upgrade"],
              "unexpected dnf mixed checks", sudo_calls(c))

        # DNF: no helper, native dnf5 update allowed and upgrade denied.
        docker("exec", c, "rm", "-f", BASE + "/dnf-maintenance")
        set_policy(c, [("/usr/bin/dnf5", "makecache", "allowed"),
                       ("/usr/bin/dnf5", "upgrade", "denied")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "allowed", "denied", 1)
        check("[WARN][DIRECT_APT] update" in result.stderr
              and "[ERROR][APT_PERMISSION_DENIED] upgrade" in result.stderr,
              "missing dnf native diagnostics", result.stderr)
        check("not_applicable" not in result.stdout, "DNF reported not_applicable", result.stdout)
        check(sudo_calls(c) == ["/usr/bin/dnf5 makecache", "/usr/bin/dnf5 upgrade"],
              "unexpected dnf native checks", sudo_calls(c))

        # DNF: fall back to /usr/bin/dnf when dnf5 is unavailable.
        docker("exec", c, "mv", "/usr/bin/dnf5", "/run/dnf5.real")
        set_policy(c, [("/usr/bin/dnf", "makecache", "allowed"), ("/usr/bin/dnf", "upgrade", "allowed")])
        result = probe(c, "15151:15151")
        frame(result, 15151, "allowed", "allowed", 0)
        check(sudo_calls(c) == ["/usr/bin/dnf makecache", "/usr/bin/dnf upgrade"],
              "unexpected dnf fallback checks", sudo_calls(c))
        docker("exec", c, "mv", "/run/dnf5.real", "/usr/bin/dnf5")

        # DNF: missing sudo and no manager.
        docker("exec", c, "mv", "/usr/bin/sudo", "/run/sudo.real")
        result = probe(c, "15151:15151")
        frame(result, 15151, "no_sudo", "no_sudo", 1)
        check("[ERROR][SUDO_MISSING]" in result.stderr, "missing dnf sudo diagnostic", result.stderr)
        docker("exec", c, "mv", "/run/sudo.real", "/usr/bin/sudo")
        docker("exec", c, "mv", "/usr/bin/dnf5", "/run/dnf5.real")
        docker("exec", c, "mv", "/usr/bin/dnf", "/run/dnf.real")
        set_policy(c, [])
        result = probe(c, "15151:15151")
        frame(result, 15151, "no_apt", "no_apt", 1)
        check("[ERROR][APT_MISSING]" in result.stderr, "missing dnf manager diagnostic", result.stderr)
        print("PASS: permissions probe covers APT and DNF helpers, native fallbacks, sudo and no-manager cases", flush=True)


def test_worker_path():
    with ubuntu() as c:
        docker("exec", c, "useradd", "-M", "-u", "15151", "patchkitprobe")
        docker("exec", c, "sh", "-ec", "mkdir -p /opt/komari && chmod 0755 /opt/komari")
        put(c, WORKER, "#!/bin/sh\necho doctor-called\n", "755")
        check(not exists(c, BASE), "/opt/komari/patchkit should not be required")
        runner = "/run/scripts/probe-worker"
        put(c, runner, ". /run/scripts/worker-path.sh\nprintf '%s' \"$worker\"\n", "755")
        result = docker("exec", c, "sh", runner)
        check(result.returncode == 0 and result.stdout == WORKER, "root did not resolve worker", result.returncode, result.stdout, result.stderr)
        result = docker("exec", "--user", "15151:15151", c, "sh", runner)
        check(result.returncode == 0 and result.stdout == WORKER, "agent did not resolve worker", result.returncode, result.stdout, result.stderr)

        docker("exec", c, "chown", "15151:15151", WORKER)
        result = docker("exec", "--user", "15151:15151", c, "sh", runner)
        check(result.returncode == 0 and result.stdout == WORKER, "agent-owned worker rejected", result.returncode, result.stderr)
        result = docker("exec", c, "sh", runner)
        check(result.returncode == 126, "root accepted agent-owned worker", result.returncode, result.stdout, result.stderr)
        docker("exec", c, "chown", "0:0", WORKER)

        docker("exec", c, "mv", WORKER, "/run/real-worker")
        docker("exec", c, "ln", "-s", "/run/real-worker", WORKER)
        for user in (None, "15151:15151"):
            cmd = ["exec"] + (["--user", user] if user else []) + [c, "sh", runner]
            result = docker(*cmd)
            check(result.returncode == 126, "symlink worker accepted", user, result.returncode, result.stderr)
        docker("exec", c, "sh", "-ec", f"unlink {WORKER}; mv /run/real-worker {WORKER}")

        docker("exec", c, "chmod", "0775", WORKER)
        result = docker("exec", "--user", "15151:15151", c, "sh", runner)
        check(result.returncode == 126, "writable worker accepted", result.returncode, result.stderr)
        docker("exec", c, "chmod", "0644", WORKER)
        result = docker("exec", "--user", "15151:15151", c, "sh", runner)
        check(result.returncode == 126, "non-executable worker accepted", result.returncode, result.stderr)
        docker("exec", c, "chmod", "0755", WORKER)

        docker("exec", c, "chmod", "0775", "/opt/komari")
        result = docker("exec", "--user", "15151:15151", c, "sh", runner)
        check(result.returncode == 126, "writable parent accepted", result.returncode, result.stderr)
        docker("exec", c, "chmod", "0755", "/opt/komari")
        docker("exec", c, "mv", "/opt/komari", "/opt/komari-real")
        docker("exec", c, "ln", "-s", "/opt/komari-real", "/opt/komari")
        result = docker("exec", c, "sh", runner)
        check(result.returncode == 126, "symlink parent accepted", result.returncode, result.stderr)
        docker("exec", c, "sh", "-ec", "unlink /opt/komari; mv /opt/komari-real /opt/komari")

        docker("exec", c, "rm", WORKER)
        for user in (None, "15151:15151"):
            cmd = ["exec"] + (["--user", user] if user else []) + [c, "sh", runner]
            result = docker(*cmd)
            check(result.returncode == 126, "missing worker accepted", user, result.returncode, result.stderr)
        put(c, WORKER, "#!/bin/sh\necho doctor-called\n", "755")
        result = docker("exec", c, "sh", "/run/scripts/check.sh")
        check(result.returncode == 0 and result.stdout.strip() == "doctor-called",
              "check.sh did not execute the unified worker", result.returncode, result.stdout, result.stderr)
        print("PASS: worker-path resolves /opt/komari/patchkit-agent and enforces path safety", flush=True)


def static_checks():
    check((SCRIPTS / "dnf-maintenance.sh").is_file(), "missing dnf-maintenance.sh")
    check(not (SCRIPTS / "apt-policy.sh.in").exists(), "apt-policy template still present")
    for name in ("apt-maintenance.sh", "dnf-maintenance.sh"):
        text = (SCRIPTS / name).read_text(encoding="utf-8")
        check("base=/opt/komari/patchkit" in text and "dir=$base/run" in text,
              f"{name} does not use /opt/komari/patchkit/run")
        check("/run/komari-patchkit" not in text, f"{name} still uses the old /run path")
        check("apt-policy" not in text, f"{name} references the removed policy script")
        check('. "$(dirname "$0")/lib/path.sh"' in text and '. "$(dirname "$0")/lib/validate.sh"' in text,
              f"{name} does not reference the shared libraries directly")
    apt = (SCRIPTS / "apt-maintenance.sh").read_text(encoding="utf-8")
    check("DPkg::Pre-Install-Pkgs::=/opt/komari/patchkit/apt-maintenance verify" in apt,
          "apt Pre-Install hook path changed")
    dnf = (SCRIPTS / "dnf-maintenance.sh").read_text(encoding="utf-8")
    for token in ("/usr/bin/dnf5", "/usr/bin/dnf", "--refresh", "makecache", "/usr/bin/rpm", "-y", "upgrade"):
        check(token in dnf, f"dnf helper missing {token}")
    probe_text = (SCRIPTS / "permissions.sh").read_text(encoding="utf-8")
    check("/opt/komari/patchkit/apt-maintenance" in probe_text
          and "/opt/komari/patchkit/dnf-maintenance" in probe_text
          and "not_applicable" not in probe_text, "permission probe is not APT/DNF aware")
    worker = (SCRIPTS / "worker-path.sh").read_text(encoding="utf-8")
    check("worker=/opt/komari/patchkit-agent" in worker and "agents/" not in worker
          and "/opt/komari/patchkit/patchkit" not in worker, "worker-path still uses the old paths")
    print("PASS: static script contracts", flush=True)


def main():
    static_checks()
    test_apt_helpers()
    test_dnf_helpers()
    test_permissions_probe()
    test_worker_path()
    print("PASS: APT/DNF hooks, permission probe and unified worker path", flush=True)


if __name__ == "__main__":
    main()
