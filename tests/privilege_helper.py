"""Exercise Privilege Helper offline, without a Worker, host mounts or system bus."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
import subprocess


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "privilege-helper.sh"
ROOT = "/opt/komari/patchkit"
UID = "15151"
PRIVATE = ROOT + "/agents/" + UID


def docker(*args, error=None):
    result = subprocess.run(["docker", *args], capture_output=True, encoding="utf-8", timeout=180)
    log = result.stderr
    if error:
        if (result.returncode != 1 or result.stdout or "[INFO][COMPLETE]" in log
                or f"[PatchKit][ERROR][{error}]" not in log):
            raise RuntimeError(f"Expected {error}, got {result}")
    elif result.returncode:
        raise RuntimeError(f"Docker {args[0]} failed: {log}")
    return result.stdout.strip(), log


def verify(image):
    with ExitStack() as cleanup:
        node, _ = docker("run", "--network", "none", "--platform", "linux/amd64", "-d", image, "sleep", "300")
        cleanup.callback(docker, "rm", "-f", node)
        docker("cp", SCRIPT, node + ":/run/privilege-helper.sh")

        def fixture(command, user="0"):
            return docker("exec", "--user", user, node, "/bin/sh", "-ec", command)[0]

        def helper(*args, user="0", error=None):
            result, log = docker("exec", "--user", user, "-e", "PATH=/tmp/extra:/usr/bin:/bin",
                                 node, "/bin/sh", "/run/privilege-helper.sh", *args, error=error)
            if not error:
                target = args[1] if len(args) == 2 else user
                assert result == f"PatchKit Privilege Helper {args[0]} OK (UID={target})", result
                for step in ("REQUEST", "ACCOUNT", "PLATFORM", "TOOLS", "DBUS", "PACKAGEKIT", "DIRECTORY", "PATH"):
                    assert f"[PatchKit][INFO][{step}]" in log, log
                assert "[ERROR]" not in log and "[INFO][COMPLETE]" in log.splitlines()[-1], log
            return log

        fixture("""
            chmod 644 /run/privilege-helper.sh
            groupadd -g 16161 pkgroup
            useradd -M -u 15151 -g pkgroup pkprobe
            mkdir -p /etc/sudoers.d /tmp/extra
            echo sentinel > /etc/sudoers.d/fixture
            printf '#!/bin/sh\\ntouch /tmp/unexpected-call\\nexit 1\\n' > /tmp/tripwire
            chmod 755 /tmp/tripwire
            for tool in id uname stat chown chmod; do ln -s /tmp/tripwire /tmp/extra/$tool; done
        """)
        sudoers = fixture("sha256sum /etc/sudoers.d/*")
        for args in ((), ("grant",), ("grant", UID, "extra"), ("install", UID), ("check", UID, UID)):
            helper(*args, error="INVALID_ARGUMENTS")
        for invalid in ("", "root", "-1", "+1", "001", "../123", "1;true", "4294967295", "1" * 40):
            helper("grant", invalid, error="INVALID_UID")
        helper("grant", "987654", error="ACCOUNT_UNKNOWN")
        helper("grant", UID, user=UID, error="ADMIN_REQUIRED")
        log = helper("check", user=UID, error="PATH_MISSING")
        assert "[WARN][BUS_UNAVAILABLE]" in log and "[WARN][PACKAGEKIT_MISSING]" in log, log
        fixture("test ! -e /opt/komari")
        assert "[WARN][ROOT_EXECUTION]" in helper("grant", "0")
        assert fixture(f"stat -c '%u:%g:%a' /opt/komari {ROOT}; ls -A {ROOT}") == "0:0:755\n0:0:755"
        helper("check")
        helper("check", UID, error="PATH_MISSING")
        fixture(f"test ! -e {ROOT}/agents; chmod 711 /opt/komari")

        helper("grant", UID)
        assert fixture(f"stat -c '%u:%g:%a' /opt/komari {ROOT} {ROOT}/agents {PRIVATE}; ls -A {PRIVATE}") == (
            "0:0:711\n0:0:755\n0:0:755\n15151:16161:700")
        helper("check", user=UID)
        helper("check", UID)
        fixture(f"""
            test ! -w /opt/komari; test ! -w {ROOT}; test ! -w {ROOT}/agents; test -w {PRIVATE}
            cp /tmp/tripwire {PRIVATE}/patchkit
            ln -s /etc/sudoers.d/fixture {PRIVATE}/link
        """, user=UID)
        fixture(f"test ! -x {PRIVATE}", user="65534")
        before = fixture(f"stat -c '%u:%g:%a:%i' {PRIVATE}/patchkit /etc/sudoers.d/fixture")
        log = helper("grant", UID)
        assert "[INFO][CREATE]" not in log and "[INFO][PERMISSIONS]" not in log
        fixture(f"chmod 0750 {PRIVATE}")
        helper("check", UID, error="PATH_MODE")
        assert "[INFO][PERMISSIONS]" in helper("grant", UID)
        helper("check", user=UID)
        assert fixture(f"stat -c '%u:%g:%a:%i' {PRIVATE}/patchkit /etc/sudoers.d/fixture") == before
        assert fixture(f"sha256sum {PRIVATE}/patchkit").split()[0] == fixture("sha256sum /tmp/tripwire").split()[0]
        fixture(f"test ! -e /tmp/unexpected-call; test ! -e {ROOT}/patchkit")
        assert fixture("sha256sum /etc/sudoers.d/*") == sudoers

        fixture(f"chown 65534 {PRIVATE}")
        helper("grant", UID, error="PATH_OWNER")
        assert fixture(f"stat -c %u {PRIVATE}") == "65534"
        fixture(f"mv {PRIVATE} {PRIVATE}.old; ln -s /tmp {PRIVATE}")
        helper("grant", UID, error="PATH_SYMLINK")
        fixture(f"mv {ROOT}/agents {ROOT}/saved; touch {ROOT}/agents")
        helper("grant", UID, error="PATH_TYPE")
        fixture("chmod 0775 /opt/komari")
        log = helper("grant", UID, error="PATH_WRITABLE")
        assert "/opt/komari" in log and "0775" in log
        assert fixture("stat -c %a /opt/komari") == "775"
        fixture("chmod 0700 /opt/komari")
        helper("grant", UID, error="PATH_ACCESS")
        fixture("mv /opt/komari /opt/other; ln -s /opt/other /opt/komari")
        helper("grant", "0", error="PATH_SYMLINK")
        fixture("test ! -e /tmp/unexpected-call")
        print(f"PASS: {image} Privilege Helper checks, directory-only grants, isolation and error reporting")


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(verify, ["ubuntu:24.04", "rockylinux:9"]))
