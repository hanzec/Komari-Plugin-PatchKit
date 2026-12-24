"""Exercise the native Linux amd64 collector via real Komari.

Run after building dist/, from a machine with a local Docker daemon and access
to the Ubuntu and Rocky repositories. No host paths, sockets or buses mounted.
The release download and the older Worker's --version output are simulated.
The new Worker and its diagnostic and scan commands run against the
container's actual system bus. The v0.1.0 Python reference is built
temporarily for comparison. A transport check replays a large synthetic
response. Two bare Ubuntu nodes exercise permission errors before an
administrator prepares the Agent directory for an unprivileged Agent.
"""

import argparse
import hashlib
import http.cookiejar
import json
import os
import secrets
import struct
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import zipapp
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path

from apt_fixture import INITIAL

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
PLUGIN = DIST / "komari-plugin-patchkit.zip"
BINARY = DIST / "patchkit-linux-amd64"
SOURCE = Path(__file__).resolve().parent / "reference"
VERSION = json.loads((ROOT / "src/plugin/komari-plugin.json").read_text(encoding="utf-8"))["version"]
OUTPUT_KIB = 1024  # Deliberately different from the managed default.
OUTPUT_ENV = f"PATCHKIT_MAX_OUTPUT_KIB={OUTPUT_KIB}"
INSTALL_DIR = "/opt/komari/patchkit"
REMOTE = "/opt/komari/patchkit-agent"
RELEASE_PREFIX = "https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download"
MIRROR_PREFIX = "https://mirror.example.org/komari/patchkit"
RELEASE_URL = f"{RELEASE_PREFIX}/v{VERSION}/{BINARY.name}"
MIRROR_URL = f"{MIRROR_PREFIX}/v{VERSION}/{BINARY.name}"
# The real release does not exist yet during CI. Serve the staged binary only
# for the exact production curl invocation, inside each disposable node.
CURL_SHIM = r"""#!/bin/sh
set -eu
[ "$#" -eq 11 ]
[ "$1" = -q ] && [ "$2" = -fsSL ] || exit 2
[ "$3" = --proto ] && [ "$4" = '=https' ] || exit 2
[ "$5" = --proto-redir ] && [ "$6" = '=https' ] || exit 2
[ "$7" = --max-time ] || exit 2
[ "$9" = --output ]
[ -f "${10}" ] && [ ! -L "${10}" ] || exit 2
case "$8:${10}:${11}" in
    75:/opt/komari/patchkit-agent.????????:"@URL@"|75:/opt/komari/patchkit-agent.????????:"@MIRROR@")
        printf '%s\n' "${11}" >> /run/patchkit-downloads
        cp /run/patchkit-release "${10}" ;;
    *) exit 2 ;;
esac
""".replace("@URL@", RELEASE_URL).replace("@MIRROR@", MIRROR_URL)
REFERENCE = "/tmp/reference.pyz"
NATIVE = "/run/patchkit-native"
EMPTY_SOCKET = "/run/dbus/empty_bus_socket"
# No service directories or includes, so this bus cannot activate PackageKit.
EMPTY_BUS = f"""<busconfig>
  <type>system</type>
  <listen>unix:path={NATIVE}{EMPTY_SOCKET}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow user="root"/>
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
  </policy>
</busconfig>
"""
PREFIX = "patchkit/v1/"
IMAGES = {
    "apt": ("ubuntu:24.04",
            "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "
            "dbus packagekit python3-gi gir1.2-packagekitglib-1.0 sudo"),
    "dnf": ("rockylinux:9", "dnf install -y dbus-daemon PackageKit PackageKit-glib python3-gobject-base"),
}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def static_digest(binary):
    # ELF64 little-endian, x86-64. Inspect the file directly on any CI host.
    data = binary.read_bytes()
    check(len(data) >= 64 and data[:7] == b"\x7fELF\x02\x01\x01"
          and struct.unpack_from("<H", data, 18)[0] == 62, "Expected Linux amd64 ELF")
    phoff, = struct.unpack_from("<Q", data, 32)
    stride, count = struct.unpack_from("<HH", data, 54)
    check(stride == 56 and count > 0 and phoff + stride * count <= len(data), "Invalid ELF program headers")
    for i in range(count):
        kind, offset, size = struct.unpack_from("<I4xQ16xQ", data, phoff + stride * i)
        check(kind != 3, "Collector requires an ELF interpreter (PT_INTERP)")
        if kind == 2:  # Static PIE may have PT_DYNAMIC relocations, but no DT_NEEDED.
            check(offset + size <= len(data) and size % 16 == 0, "Invalid ELF dynamic segment")
            tags = struct.iter_unpack("<qQ", data[offset:offset + size])
            check(all(tag != 1 for tag, _ in tags), "Collector requires a shared library (DT_NEEDED)")
    return hashlib.sha256(data).hexdigest()


def docker(*args, token=None, timeout=180, exit_code=0):
    env = dict(os.environ, AGENT_TOKEN=token) if token else None
    run = subprocess.run(["docker", *args], env=env, timeout=timeout, encoding="utf-8",
                         errors="replace", capture_output=True)
    check(run.returncode == exit_code,
          f"docker {args[0]} exited {run.returncode}: {run.stderr[-1000:] or run.stdout[-500:]}")
    return run.stdout.strip()


def wait_for(description, probe, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            value = probe()
            if value:
                return value
        except urllib.error.HTTPError as exc:
            if exc.code not in (404, 503):
                raise
        except (urllib.error.URLError, ConnectionError):
            pass
        time.sleep(1)
    raise TimeoutError(description)


class Api:
    def __init__(self, origin):
        self.origin = origin
        self.csrf = ""
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(self, path, body=None, content_type="application/json", status=200):
        headers = {"Origin": self.origin, "Referer": self.origin + "/", "Sec-Fetch-Site": "same-origin",
                   "Content-Type": content_type, "X-PatchKit-CSRF": self.csrf}
        if body is not None and not isinstance(body, bytes):
            body = json.dumps(body).encode()
        req = urllib.request.Request(self.origin + "/api/" + path, body, headers)
        with self.opener.open(req, timeout=20) as response:
            check(response.status == status, f"{path}: HTTP {response.status}")
            return json.load(response)

    def install(self):
        wait_for("Server startup", lambda: self.request("install/status"))
        creds = {"username": "patchkit-test", "password": "Lab42" + secrets.token_hex(15)}
        self.request("install/complete", dict(creds, sitename="PatchKit Lab", metric_dsn="./data/metric.db"))
        wait_for("Server login", lambda: self.request("login", creds))
        data = PLUGIN.read_bytes()
        session = self.request("admin/upload/init", {
            "purpose": "plugin", "size": len(data), "filename": PLUGIN.name,
        })["data"]
        check(len(data) <= session["chunk_size"], "ZIP exceeds the single-chunk test limit")
        boundary = secrets.token_hex(16)
        chunk = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="upload_id"\r\n\r\n{session["upload_id"]}\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="chunk_index"\r\n\r\n0\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="chunk_data"; filename="plugin.zip"\r\n'
            'Content-Type: application/octet-stream\r\n\r\n'
        ).encode() + data + f"\r\n--{boundary}--\r\n".encode()
        self.request("admin/upload/chunk", chunk, f"multipart/form-data; boundary={boundary}")
        self.request("admin/upload/merge", {"upload_id": session["upload_id"]})
        self.request("admin/plugin/enabled", {"short": "patchkit", "enabled": True, "approved": True})
        wait_for("Plugin registration", self.nodes)
        settings = self.request("admin/plugin/configuration?short=patchkit")["data"]
        form = settings["configuration"]
        check(form["type"] == "managed" and any(
            item["type"] == "textbox" and "/admin/plugin-page?short=patchkit" in item["name"]
            for item in form["data"]
        ), "Missing native plugin settings entry")
        defaults = settings["data"]
        check(defaults["workerDownloadPrefix"] == RELEASE_PREFIX and any(
            item.get("key") == "workerDownloadPrefix" and item["type"] == "string"
            and item["default"] == RELEASE_PREFIX for item in form["data"]
        ), "Missing managed worker download prefix or wrong default")
        check(defaults["autoUpgradeWorker"] is True and self.nodes()["policy"]["autoUpgradeWorker"] is True
              and any(item.get("key") == "autoUpgradeWorker" and item["type"] == "switch"
                      and item["default"] is True for item in form["data"]),
              "Automatic Worker upgrades must be on by default")
        check(defaults["maxOutputKiB"] == 4096 and any(
            item.get("key") == "maxOutputKiB" and item["type"] == "number" and item["default"] == 4096
            for item in form["data"]
        ), "Missing managed collector output limit or wrong default")
        for saved in (dict(defaults, intervalHours=2, jitterMinutes=0, concurrency=1,
                           maxOutputKiB=64, autoUpgradeWorker=False),
                      dict(defaults, maxOutputKiB=8192),
                      dict(defaults, maxOutputKiB=OUTPUT_KIB)):
            self.request("admin/plugin/configuration", {"short": "patchkit", "data": saved})
            policy = self.nodes()["policy"]
            check(policy["autoUpgradeWorker"] is saved["autoUpgradeWorker"], "Worker upgrade switch not reloaded")
            check(policy["maxOutputKiB"] == saved["maxOutputKiB"] and all(saved[k] == v for k, v in policy.items()),
                  "Settings not applied after reload")
        try:
            Api(self.origin).nodes()
        except urllib.error.HTTPError as exc:
            check(exc.code == 401, f"Expected anonymous HTTP 401, received {exc.code}")
        else:
            raise RuntimeError("Anonymous access was granted")
        print("Plugin uploaded and enabled, settings reloaded, anonymous access rejected", flush=True)

    def nodes(self):
        result = self.request(PREFIX + "nodes")
        self.csrf = result["csrf"]
        return result

    def run(self, action, ids, error=None, *, limit_kib=OUTPUT_KIB):
        if action in ("deploy", "upgrade"):
            path = "deployments" if action == "deploy" else "upgrades"
            submission = self.request(PREFIX + path, {"nodes": ids, "confirmed": True}, status=202)
        else:
            submission = self.request(PREFIX + "scans", {"action": action, "nodes": ids}, status=202)
        run_id = submission["run_id"]
        expected = "failed" if error else "success"

        def finished():
            entries = self.request(PREFIX + "runs/" + run_id)["entries"]
            check(sorted(row["uuid"] for row in entries) == sorted(ids), "Wrong task targets")
            if not all(row["finished_at"] for row in entries):
                return False
            for row in entries:
                check(row["action"] == action and row["run_id"] == run_id and row["task_id"],
                      f"Wrong task identity: {row}")
                check(row["status"] == expected and row["error"] == error, f"Unexpected {action} result: {row}")
            return entries

        entries = wait_for(f"Agent {action}", finished, timeout=240 if action == "upgrade" else 150)
        payloads = {}
        if action in ("permissions", "doctor"):
            nodes = {n["uuid"]: n for n in self.nodes()["nodes"]}
        for row in entries:
            task = self.request("admin/task/" + row["task_id"])["data"]
            if action == "deploy":
                check("PATCHKIT_MAX_OUTPUT_KIB" not in task["command"], "Output limit leaked into deployment")
                continue
            result, = task["results"]
            check(result["client"] == row["uuid"], "Wrong Agent result owner")
            if action in ("version", "upgrade"):
                if action == "version":
                    check(task["command"].endswith('\n"$worker" --version') and
                          "worker=/opt/komari/patchkit-agent" in task["command"]
                          and "agents/" not in task["command"], "Unexpected Worker version command")
                else:
                    check(MIRROR_URL in task["command"], "Worker upgrade did not use the configured mirror")
                check(result["exit_code"] == (1 if error else 0), f"Unexpected {action} exit code")
                payloads[row["uuid"]] = result["result"].strip().split("\n", 1)[0]
                continue
            frame = result["result"]
            command = f'PATCHKIT_MAX_OUTPUT_KIB={limit_kib} "$worker" {action}'
            if action in ("permissions", "doctor"):
                check("PATCHKIT-PERMISSIONS/1" in task["command"], "Missing permission probe")
                frame = verify_permissions(nodes[row["uuid"]], row, result)
                if action == "permissions":
                    check(REMOTE not in task["command"] and not frame and row["snapshot_id"] is None,
                          "Standalone permission probe ran the Worker or wrote a snapshot")
                    continue
                check(task["command"].endswith("\n" + command), "Wrong doctor command or output limit")
            else:
                check(task["command"].endswith("\n" + command) and "PATCHKIT-SERVICES/1" in task["command"],
                      "Wrong service probe or output limit")
                line, frame = frame.split("\n", 1)
                fields = line.split()
                check(fields[0] == "PATCHKIT-SERVICES/1" and len(fields) >= 5, "Missing service frame")
                report = row["restart_services"]
                check(report["source"] == (None if fields[1] == "none" else fields[1])
                      and report["status"] == fields[2] and report["services"] == fields[5:]
                      and report["truncated"] == (fields[4] == "1"), "Incorrect service restart list")
            check(result["exit_code"] == 0, "Wrong Agent result")
            check((len(frame.encode()) > limit_kib * 1024) == (error == "OUTPUT_TOO_LARGE"),
                  "Unexpected Agent response size for configured limit")
            payloads[row["uuid"]] = parse_frame(frame, action)
        return run_id, payloads

    def packages(self, uuid, run_id):
        rows = []
        for page in range(1, 10001):
            path = f"nodes/{uuid}/packages?snapshot_id={run_id}&page={page}&limit=100"
            data = self.request(PREFIX + path)
            rows.extend(data["packages"])
            if len(rows) == data["total"]:
                return rows
            check(data["packages"] and len(rows) < data["total"], "Incorrect package pagination")
        raise RuntimeError("Unbounded pagination")


def verify_permissions(node, row, result):
    uid, update, upgrade = {
        ("apt", None): (0, "root", "root"),
        ("dnf", None): (0, "root", "root"),
        ("unprivileged", "SUDO_MISSING"): (15151, "no_sudo", "no_sudo"),
        ("unprivileged", "APT_PERMISSION_DENIED"): (15151, "allowed", "denied"),
        ("disabled", "REMOTE_DISABLED"): (None, "unknown", "unknown"),
    }[node["name"], row["error"]]
    permissions = row["permissions"]
    check(permissions and permissions == node["permissions"] and permissions["checked_at"]
          and permissions["uid"] == uid and permissions["apt_update"] == update and permissions["apt_upgrade"] == upgrade
          and permissions["remote"] == ("disabled" if uid is None else "enabled")
          and permissions["warning"] == ("ROOT_EXECUTION" if uid == 0 else None)
          and permissions["error"] == row["error"], f"Wrong permission report for {node['name']}: {permissions}")
    if uid is None:
        check(result["exit_code"] == -1 and result["result"] == "Remote control is disabled.",
              "Expected native Agent rejection of remote execution")
        return ""
    header, separator, rest = result["result"].partition("\n")
    check(result["exit_code"] == 0 and separator and header == f"PATCHKIT-PERMISSIONS/1 {uid} {update} {upgrade}",
          "Unexpected Agent permission frame")
    return rest


def stage_release(container, fixtures, parent=True):
    docker("cp", fixtures / "curl", container + ":/usr/local/bin/curl")
    docker("cp", BINARY, container + ":/run/patchkit-release")
    docker("exec", container, "chmod", "755", "/usr/local/bin/curl")
    docker("exec", container, "chmod", "644", "/run/patchkit-release")
    if parent:
        docker("exec", container, "sh", "-ec", "mkdir -p /opt/komari && chmod 0755 /opt/komari")
    docker("exec", container, "test", "!", "-e", REMOTE)


def setup_node(container, command, fixtures):
    print(f"Installing dependencies in {container}", flush=True)
    docker("exec", container, "sh", "-ec", command, timeout=900)
    docker("exec", container, "sh", "-ec",
           "dbus-uuidgen --ensure; mkdir -p /run/dbus; dbus-daemon --system --fork")
    stage_release(container, fixtures)
    docker("cp", fixtures / "empty-bus.conf", container + ":/run/empty-bus.conf")
    docker("cp", fixtures / "reference.pyz", container + ":" + REFERENCE)
    docker("exec", container, "chmod", "644", REFERENCE)


def verify_install(container, digest, expected_urls, owner="0:0"):
    downloads = docker("exec", container, "cat", "/run/patchkit-downloads").splitlines()
    check(downloads == expected_urls, f"{container}: unexpected worker downloads: {downloads}")
    mode = docker("exec", container, "stat", "-c", "%u:%g:%a", REMOTE).strip()
    check(mode == owner + ":755", f"{container}: incorrect Worker permissions: {mode}")
    check(docker("exec", container, "sha256sum", REMOTE).split()[0] == digest,
          f"{container}: unexpected installed Worker digest")
    docker("exec", container, "test", "!", "-e", INSTALL_DIR)
    leftovers = docker("exec", container, "sh", "-c", "ls -d /opt/komari/patchkit-agent.* 2>/dev/null || :").strip()
    check(leftovers == "", f"{container}: unexpected Worker leftovers: {leftovers}")


def isolate_native(container):
    # No loader, libraries, Python or PackageKit files in the client root.
    docker("exec", container, "mkdir", "-p", NATIVE + "/run/dbus", NATIVE + "/dev")
    docker("exec", container, "touch", NATIVE + "/dev/null")
    docker("exec", container, "cp", "-L", "--parents", REMOTE,
           "/etc/passwd", "/etc/group", "/var/lib/dbus/machine-id", NATIVE)
    docker("exec", container, "ln", "-s", "../run", NATIVE + "/var/run")
    docker("exec", container, "sh", "-ec",
           'if [ -f /run/reboot-required ]; then touch "$1/run/reboot-required"; fi', "sh", NATIVE)
    for action in ("doctor", "scan"):
        local(container, action, "chroot", NATIVE, REMOTE, error="BUS_UNAVAILABLE")

    pid = docker("exec", container, "dbus-daemon", "--config-file=/run/empty-bus.conf", "--fork", "--print-pid")
    check(pid.isdecimal() and int(pid) > 1, "Invalid private D-Bus PID")
    try:
        for action in ("doctor", "scan"):
            local(container, action, "env", "DBUS_SYSTEM_BUS_ADDRESS=unix:path=" + EMPTY_SOCKET,
                  "chroot", NATIVE, REMOTE, error="SERVICE_UNAVAILABLE")
    finally:
        docker("exec", container, "sh", "-ec", 'kill "$1"', "sh", pid)
    print(container, "isolated collector distinguished missing D-Bus and missing PackageKit", flush=True)

    socket = "/run/dbus/system_bus_socket"
    docker("exec", container, "ln", socket, NATIVE + socket)


def parse_frame(frame, action, schema=2, error=None):
    frame = frame.removesuffix("\n")
    check(frame.startswith(f"PATCHKIT/{schema} ") and "\n" not in frame, "Invalid collector frame")
    payload = json.loads(frame.split(" ", 1)[1])
    check(payload["action"] == action and payload["schema"] == schema, "Wrong collector envelope")
    check(payload["collector_version"] == ("0.1.0" if schema == 1 else VERSION), "Wrong collector version")
    if error:
        check(payload["backend"] is None and payload["status"] == "error" and payload["error"]["code"] == error
              and "counts" not in payload and "packages" not in payload,
              f"Expected {error} for {action}, got {payload}")
    else:
        check(payload["status"] == "ok", f"Collector {action} failed")
    return payload


def local(container, action, *command, schema=2, error=None):
    frame = docker("exec", container, *command, action, timeout=100 if not error else 10,
                   exit_code=1 if error else 0)
    # docker() strips the single trailing LF. Count it in the wire budget.
    return parse_frame(frame, action, schema, error), len(frame.encode()) + 1


def expand_packages(rows):
    expanded = []
    for row in rows:
        check(set(row) == {"id", "installed", "security", "restart", "evidence"},
              "Unexpected v2 package fields")
        check(type(row["security"]) is bool and isinstance(row["installed"], list)
              and all(isinstance(v, str) for v in row["installed"])
              and (row["restart"] is None or isinstance(row["restart"], str))
              and isinstance(row["evidence"], str), "Wrong v2 package types")
        name, candidate, arch, _ = row["id"].split(";")
        expanded.append({
            "id": row["id"], "name": name, "candidate": candidate, "arch": arch,
            "installed": row["installed"], "restart": row["restart"],
            "classification": "security" if row["security"] else "unknown",
            "evidence": row["evidence"],
        })
    return expanded


def package_signatures(rows):
    # Independent scans can differ in their time-limited GetUpdateDetail hints.
    # The API is checked against its own Agent task including restart below.
    signatures = {r["id"]: dict(r, restart=None, installed=sorted(r["installed"])) for r in rows}
    check(len(signatures) == len(rows), "Duplicate package IDs")
    return signatures


def compare(container, action):
    baseline, old_size = local(container, action, "/usr/bin/python3", "-I", REFERENCE, schema=1)
    binary, new_size = local(container, action, "env", OUTPUT_ENV, "chroot", NATIVE, REMOTE)
    check(new_size <= OUTPUT_KIB * 1024, "Native response exceeded the configured limit")
    for key, value in baseline.items():
        if key not in ("schema", "collected_at", "collector_version", "packages", "truncated"):
            check(binary[key] == value, f"{container} {action}: native/reference {key} mismatch")
    if action == "scan":
        expected = package_signatures(baseline["packages"])
        actual = package_signatures(expand_packages(binary["packages"]))
        # The reference has a fixed 64 KiB limit, so v2 may return additional rows.
        check(all(actual.get(key) == row for key, row in expected.items()), "Native/reference packages differ")
        if not baseline["truncated"]:
            check(not binary["truncated"] and len(actual) == len(expected), "Unexpected native truncation")
        if expected and len(actual) == len(expected):
            check(new_size < old_size, f"{container}: v2 scan was not smaller than v1")
        print(container, f"v1 {old_size} bytes ({len(expected)} rows), v2 {new_size} bytes ({len(actual)} rows)",
              flush=True)
    return binary


def verify(api, containers, digest, fixtures):
    ids = list(containers)
    wait_for("Agent connections", lambda: sorted(n["uuid"] for n in api.nodes()["nodes"] if n["online"])
             == sorted(ids))
    check(api.nodes()["workerDownloadUrl"] == RELEASE_URL, "Wrong default download preview")
    old_version = "0.1.5"
    old = fixtures / "older-worker"
    old.write_bytes(f'#!/bin/sh\n[ "$1" = --version ] && echo {old_version}\n'.encode())
    old_digest = hashlib.sha256(old.read_bytes()).hexdigest()

    def install_old(container):
        docker("cp", old, container + ":/run/older-worker")
        docker("exec", container, "install", "-m", "0755", "/run/older-worker", REMOTE)

    api.run("deploy", ids)
    for container in containers.values():
        verify_install(container, digest, [RELEASE_URL])

    settings = api.request("admin/plugin/configuration?short=patchkit")["data"]["data"]
    api.request("admin/plugin/configuration", {
        "short": "patchkit", "data": dict(settings, workerDownloadPrefix=MIRROR_PREFIX + "/"),
    })
    check(api.nodes()["workerDownloadUrl"] == MIRROR_URL, "Wrong mirror download preview after reload")
    # Start from an older Worker so the short install command must download the mirror copy.
    for container in containers.values():
        install_old(container)
    api.run("deploy", ids)
    for container in containers.values():
        verify_install(container, digest, [RELEASE_URL, MIRROR_URL])

    # A corrupt mirror download fails at checksum without replacing the old Worker
    # or leaving the temporary file next to /opt/komari/patchkit-agent.
    for container in containers.values():
        install_old(container)
        docker("exec", container, "sh", "-ec", "printf corrupt > /run/patchkit-release")
    failed, _ = api.run("deploy", ids, error="DEPLOY_CHECKSUM")
    for container in containers.values():
        check(docker("exec", container, "sha256sum", REMOTE).split()[0] == old_digest,
              f"{container}: checksum failure replaced the old Worker")
        check(docker("exec", container, "stat", "-c", "%u:%g:%a", REMOTE).strip() == "0:0:755",
              f"{container}: checksum failure changed Worker mode")
        leftovers = docker("exec", container, "sh", "-c",
                           "ls -d /opt/komari/patchkit-agent.* 2>/dev/null || :").strip()
        check(leftovers == "", f"{container}: checksum failure left temporary files: {leftovers}")
        check(docker("exec", container, "cat", "/run/patchkit-downloads").splitlines()
              == [RELEASE_URL, MIRROR_URL, MIRROR_URL],
              f"{container}: unexpected downloads after checksum failure")
        docker("cp", BINARY, container + ":/run/patchkit-release")
        docker("exec", container, "chmod", "0644", "/run/patchkit-release")
        docker("exec", container, "install", "-o", "0", "-g", "0", "-m", "0755",
               "/run/patchkit-release", REMOTE)
    for uid in ids:
        entry = next(row for row in api.request(PREFIX + f"runs/{failed}")["entries"] if row["uuid"] == uid)
        check(entry.get("agent_uid") == 0 and entry.get("deployment_step") == "CHECKSUM"
              and any("sha256 mismatch for patchkit-agent" in line for line in entry.get("deployment_log", [])),
              f"Missing failed deploy details: {entry}")
    for container in containers.values():
        verify_install(container, digest, [RELEASE_URL, MIRROR_URL, MIRROR_URL])
        isolate_native(container)
    for node in api.nodes()["nodes"]:
        check(node["doctor"] is None and node["latest"] is None, "Deployment wrote a diagnostic or scan")
    print("Default and mirror installs verified on both nodes, bad mirror checksum preserved the release", flush=True)

    for action in ("doctor", "scan"):
        with ThreadPoolExecutor(max_workers=2) as pool:
            expected = dict(zip(ids, pool.map(lambda c: compare(c, action), containers.values())))
        run_id, agent = api.run(action, ids)
        for node in api.nodes()["nodes"]:
            uid = node["uuid"]
            baseline = expected[uid]
            actual = node["doctor" if action == "doctor" else "latest"]
            check(actual["snapshot_id"] == run_id, "Incorrect snapshot after " + action)
            check(baseline["backend"] == node["name"], "Unexpected PackageKit backend")
            for key, value in agent[uid].items():
                if key != "packages":
                    check(actual[key] == value, f"{node['name']} {action}: Agent/API {key} mismatch")
            for key, value in baseline.items():
                if key not in ("collected_at", "packages"):
                    check(actual[key] == value, f"{node['name']} {action}: {key} mismatch")
            if action == "scan":
                rows = api.packages(uid, run_id)
                check(rows == expand_packages(agent[uid]["packages"]), "API did not reconstruct v2 packages")
                check(package_signatures(rows) == package_signatures(expand_packages(baseline["packages"])),
                      f"{node['name']}: remote native packages differ")
                history = api.request(PREFIX + f"nodes/{uid}/history")["entries"]
                check([e["action"] for e in history] == ["scan", "doctor", "deploy", "deploy", "deploy"]
                      and [e["error"] for e in history] == [None, None, "DEPLOY_CHECKSUM", None, None],
                      "Incomplete deployment and scan history")
            print(node["name"], action, "isolated native client, v0.1.0 reference and Agent matched",
                  actual.get("counts", actual.get("packagekit_version")), flush=True)

    snapshots = {n["uuid"]: (n["doctor"], n["latest"]) for n in api.nodes()["nodes"]}
    api.run("permissions", ids)
    for node in api.nodes()["nodes"]:
        check((node["doctor"], node["latest"]) == snapshots[node["uuid"]], "Permission check changed snapshots")
    print("Both root Agents reported warnings and retained doctor and scan snapshots", flush=True)


def verify_upgrades(api, containers, digest, fixtures):
    ids = list(containers)
    initial = api.nodes()
    check(initial["workerTargetVersion"] == VERSION and initial["workerUpgradeAvailable"] is True,
          "Worker upgrade target does not match the release")
    snapshots = {n["uuid"]: (n["doctor"], n["latest"]) for n in initial["nodes"]}
    old_version = "0.1.5"
    old = fixtures / "older-worker"
    old.write_bytes(f'#!/bin/sh\n[ "$1" = --version ] && echo {old_version}\n'.encode())
    old_digest = hashlib.sha256(old.read_bytes()).hexdigest()
    downloads = [RELEASE_URL, MIRROR_URL, MIRROR_URL]
    for container in containers.values():
        # Restore the mirror after the checksum rejection test. Only the old
        # program is a stub; the release download serves the new build.
        docker("exec", container, "cp", REMOTE, "/run/patchkit-release")
        docker("cp", old, container + ":/run/older-worker")
        docker("exec", container, "install", "-m", "0755", "/run/older-worker", REMOTE)

    def verify_state(version, expected_digest):
        nodes = api.nodes()["nodes"]
        check(sorted(n["uuid"] for n in nodes) == sorted(ids), "Worker action changed node inventory")
        for node in nodes:
            uid, worker = node["uuid"], node["worker"]
            check(worker["version"] == version and worker["checked_at"]
                  and worker["status"] == ("current" if version == VERSION else "outdated"),
                  f"Incorrect Worker state: {worker}")
            check((node["doctor"], node["latest"]) == snapshots[uid], "Worker action changed saved snapshots")
            verify_install(containers[uid], expected_digest, downloads)

    probe, versions = api.run("version", ids)
    check(versions == dict.fromkeys(ids, old_version), "Agent did not detect the older Worker")
    verify_state(old_version, old_digest)

    # A corrupt upgrade download fails at checksum before replacing anything.
    for container in containers.values():
        docker("exec", container, "sh", "-ec", "printf corrupt > /run/patchkit-release")
    failed, _ = api.run("upgrade", ids, error="DEPLOY_CHECKSUM")
    downloads.append(MIRROR_URL)
    verify_state(old_version, old_digest)
    for uid in ids:
        entry = next(row for row in api.request(PREFIX + f"runs/{failed}")["entries"] if row["uuid"] == uid)
        check(entry["deployment_step"] == "CHECKSUM"
              and any("sha256 mismatch" in line for line in entry.get("deployment_log", [])),
              f"Missing failed upgrade checksum details: {entry}")
    for container in containers.values():
        docker("cp", BINARY, container + ":/run/patchkit-release")
        docker("exec", container, "chmod", "644", "/run/patchkit-release")

    success, frames = api.run("upgrade", ids)
    check(frames == dict.fromkeys(ids, "PATCHKIT-UPGRADE/1 OK " + digest + " 0"), "Wrong upgrade response")
    downloads.append(MIRROR_URL)
    verify_state(VERSION, digest)
    for uid in ids:
        history = api.request(PREFIX + f"nodes/{uid}/history")["entries"]
        check([(r["run_id"], r["action"], r["error"]) for r in history[:3]] == [
            (success, "upgrade", None), (failed, "upgrade", "DEPLOY_CHECKSUM"), (probe, "version", None)
        ], "Missing Worker version or upgrade history")
        row = history[0]
        check(row["source"] == "manual" and row["worker_from"] == old_version
              and row["worker_target"] == VERSION and row["worker_version"] == VERSION,
              f"Incorrect upgrade history: {row}")
        check(history[1]["worker_version"] is None and history[1]["worker_from"] == old_version
              and history[1]["deployment_step"] == "CHECKSUM",
              f"Incorrect failed upgrade history: {history[1]}")
    print("Both Workers preserved on checksum failure, then upgraded and reported the new version", flush=True)


def verify_maintenance(api, uid, container):
    # PackageKit comparisons are complete. Restrict further APT operations to
    # the local fixture. No maintainer scripts, external sources or host mounts.
    docker("exec", container, "sh", "-ec", INITIAL + r"""
printf 'DPkg::Pre-Invoke { "sleep 15"; };\n' > /etc/apt/apt.conf.d/98patchkithold
""")
    api.nodes()

    def start(operation, **params):
        body = {"nodes": [uid], "maintenance": dict(params, operation=operation, confirmed=True)}
        return api.request(PREFIX + "maintenance", body, status=202)["run_id"]

    def entry(run_id):
        row, = api.request(PREFIX + "runs/" + run_id)["entries"]
        check(row["uuid"] == uid and row["action"] == "maintenance", "Unexpected maintenance entry")
        return row

    def done(run_id):
        wait_for("Maintenance completion", lambda: entry(run_id)["finished_at"])
        row = entry(run_id)
        check(row["status"] == "success", f"Maintenance failed: {row}")
        return row

    check(done(start("status"))["maintenance"] == {"status": "idle"}, "Expected idle status")
    check(done(start("update"))["maintenance"]["exit_code"] == 0, "Offline index refresh failed")
    run_id = start("upgrade-package", package="pkfixture-a")
    wait_for("Live status", lambda: entry(run_id)["maintenance"] or entry(run_id)["finished_at"])
    live = entry(run_id)
    check(live["status"] == "waiting" and live["maintenance"]["status"] == "running" and
          live["maintenance"]["task_id"] == run_id, f"Missing in-flight status: {live}")
    settings = api.request("admin/plugin/configuration?short=patchkit")["data"]["data"]
    api.request("admin/plugin/configuration", {"short": "patchkit", "data": settings})
    wait_for("Plugin reload", api.nodes)
    final = done(run_id)
    check(final["task_id"] == live["task_id"] and final["maintenance"]["status"] == "success",
          "Reload lost the original maintenance task")
    check(docker("exec", container, "dpkg-query", "-W", "-f=${Version}", "pkfixture-a") == "2",
          "Fixture package did not upgrade")
    log = api.request(PREFIX + f"nodes/{uid}/logs?run_id={run_id}")
    events = log["events"]
    check(log["run_id"] == run_id and not log["truncated"] and events[0]["stage"] == "starting" and
          events[-1]["stage"] == "finished" and any(e["current_package"] == "pkfixture-a" for e in events),
          "Incomplete execution log")
    history = api.request(PREFIX + f"nodes/{uid}/history")["entries"]
    check(history[0] == final and "events" not in final["maintenance"], "Invalid task history")
    check(done(start("status"))["maintenance"] == final["maintenance"], "Last status changed")
    hook = docker("exec", container, "stat", "-c", "%u:%g:%a", INSTALL_DIR + "/apt-maintenance").strip()
    check(hook == "0:0:755", f"Unexpected APT hook metadata: {hook}")
    print("Live APT hook, status, plugin reload, offline package upgrade, history and logs passed", flush=True)


def verify_dnf_maintenance(api, uid, container):
    # The root Agent writes the embedded DNF hook on its first maintenance call.
    def start(operation, **params):
        body = {"nodes": [uid], "maintenance": dict(params, operation=operation, confirmed=True)}
        return api.request(PREFIX + "maintenance", body, status=202)["run_id"]

    def entry(run_id):
        row, = api.request(PREFIX + "runs/" + run_id)["entries"]
        check(row["uuid"] == uid and row["action"] == "maintenance", "Unexpected maintenance entry")
        return row

    def done(run_id):
        wait_for("DNF maintenance completion", lambda: entry(run_id)["finished_at"], timeout=240)
        row = entry(run_id)
        check(row["status"] == "success", f"DNF maintenance failed: {row}")
        return row

    check(done(start("status"))["maintenance"] == {"status": "idle"}, "Expected idle DNF status")
    run_id = start("update")
    final = done(run_id)
    check(final["maintenance"]["status"] == "success" and final["maintenance"]["exit_code"] == 0,
          f"DNF metadata refresh failed: {final}")
    check(final["maintenance"]["action"] == "update" and final["maintenance"]["package"] is None,
          f"Unexpected DNF maintenance record: {final}")
    hook = docker("exec", container, "stat", "-c", "%u:%g:%a", INSTALL_DIR + "/dnf-maintenance").strip()
    check(hook == "0:0:755", f"Unexpected DNF hook metadata: {hook}")
    run_dir = docker("exec", container, "stat", "-c", "%u:%g:%a", INSTALL_DIR + "/run").strip()
    status = docker("exec", container, "stat", "-c", "%u:%g:%a", INSTALL_DIR + "/run/status").strip()
    check(run_dir == "0:0:755" and status == "0:0:644", f"Unexpected DNF run metadata: {run_dir} {status}")
    log = api.request(PREFIX + f"nodes/{uid}/logs?run_id={run_id}")
    events = log["events"]
    check(log["run_id"] == run_id and not log["truncated"] and events[0]["stage"] == "starting" and
          events[-1]["stage"] == "finished", "Incomplete DNF execution log")
    check(done(start("status"))["maintenance"] == final["maintenance"], "Last DNF status changed")
    print("Root DNF hook installation, metadata refresh, status and logs passed", flush=True)


def verify_large_response(api, uid, container, fixtures):
    # Exercise the actual Agent transport independent of repository size. Replay
    # the same valid frame after lowering the limit to test server enforcement.
    data = json.loads((ROOT / "doc/examples/apt-v2.json").read_text(encoding="utf-8"))
    rows = [dict(data["packages"][i % 2], id=f"testpackage{i};1.2.4;amd64;example-updates")
            for i in range(1000)]
    data.update(collector_version=VERSION, packages=rows,
                counts={"updates": 1000, "security_marked": 500, "unclassified": 500})
    wire = ("PATCHKIT/2 " + json.dumps(data, separators=(",", ":")) + "\n").encode()
    check(64 * 1024 < len(wire) <= OUTPUT_KIB * 1024, "Invalid large response fixture")
    (fixtures / "response").write_bytes(wire)
    (fixtures / "replay").write_bytes(b'#!/bin/sh\n[ "$1" = scan ] && cat /run/response\n')
    docker("cp", fixtures / "response", container + ":/run/response")
    docker("cp", fixtures / "replay", container + ":/run/replay")
    docker("exec", container, "install", "-m", "0755", "/run/replay", REMOTE)
    # Simulate needrestart only on the disposable replay node. The real
    # Agent must preserve both frames and the plugin must store them separately.
    (fixtures / "needrestart").write_bytes(
        b'#!/bin/sh\n[ "$*" = "-b -r l -l" ] || exit 2\n'
        b'echo "NEEDRESTART-VER: 3.6"\necho "NEEDRESTART-SVC: demo.service"\n'
        b'echo "NEEDRESTART-SVC: worker@2.service"\necho "NEEDRESTART-SVC: demo.service"\n')
    docker("cp", fixtures / "needrestart", container + ":/run/needrestart")
    docker("exec", container, "install", "-m", "0755", "/run/needrestart", "/usr/sbin/needrestart")
    run_id, received = api.run("scan", [uid])
    check(received[uid] == data, "Large response changed during transport")
    report = next(n["restart_services"] for n in api.nodes()["nodes"] if n["uuid"] == uid)
    check(report["source"] == "needrestart" and report["status"] == "ok"
          and sorted(report["services"]) == ["demo.service", "worker@2.service"], "Missing restart service list")

    settings = api.request("admin/plugin/configuration?short=patchkit")["data"]["data"]
    api.request("admin/plugin/configuration", {"short": "patchkit", "data": dict(settings, maxOutputKiB=64)})
    check(api.nodes()["policy"]["maxOutputKiB"] == 64, "Output limit not reloaded")
    check(api.request(PREFIX + "runs/" + run_id)["entries"][0]["restart_services"] == report,
          "Service restart list did not survive reload")
    api.run("scan", [uid], error="OUTPUT_TOO_LARGE", limit_kib=64)
    node = next(n for n in api.nodes()["nodes"] if n["uuid"] == uid)
    check(node["latest"]["snapshot_id"] == run_id, "Oversize result replaced a successful scan")
    check(api.packages(uid, run_id) == expand_packages(rows), "Snapshot changed after lowering the limit")
    print(f"Agent preserved {len(wire)} bytes, oversize rejected after reload, snapshot retained", flush=True)


def verify_unified_agent(api, uid, container, digest, fixtures):
    stage_release(container, fixtures, parent=False)
    agent_uid = "15151"
    gid = docker("exec", container, "id", "-g", "patchkitprobe").strip()
    owner = f"{agent_uid}:{gid}"

    def downloads():
        return docker("exec", container, "cat", "/run/patchkit-downloads").splitlines()

    def reset_downloads():
        docker("exec", container, "sh", "-ec", ": > /run/patchkit-downloads")

    def temp_leftovers():
        return docker("exec", container, "sh", "-c",
                      "ls -d /opt/komari/patchkit-agent.* 2>/dev/null || :").strip()

    def maintenance(operation, **params):
        body = {"nodes": [uid], "maintenance": dict(params, operation=operation, confirmed=True)}
        return api.request(PREFIX + "maintenance", body, status=202)["run_id"]

    def finished(run_id, timeout=240):
        def probe():
            row, = api.request(PREFIX + "runs/" + run_id)["entries"]
            return row if row["finished_at"] else None
        return wait_for("Maintenance completion", probe, timeout=timeout)

    # The short install command needs an Agent-owned /opt/komari to create its
    # temporary file next to /opt/komari/patchkit-agent.
    failed, _ = api.run("deploy", [uid], error="DEPLOY_PERMISSION")
    entry, = api.request(PREFIX + "runs/" + failed)["entries"]
    check(entry.get("agent_uid") == 15151 and entry.get("deployment_step") == "INSTALL"
          and any("cannot create temporary file" in line for line in entry.get("deployment_log", [])),
          f"Unprivileged deploy did not report INSTALL: {entry}")
    docker("exec", container, "test", "!", "-e", REMOTE)
    docker("exec", container, "test", "!", "-e", "/run/patchkit-downloads")

    # An administrator prepares the Agent directory for the unprivileged account.
    docker("exec", container, "sh", "-ec",
           f"install -d -o patchkitprobe -g {gid} -m 0755 /opt/komari; "
           "touch /run/patchkit-downloads; chown patchkitprobe /run/patchkit-downloads; chmod 0644 /run/patchkit-downloads")

    # A corrupt download fails at checksum without creating the Worker or temp files.
    docker("exec", container, "sh", "-ec", "printf corrupt > /run/patchkit-release")
    failed, _ = api.run("deploy", [uid], error="DEPLOY_CHECKSUM")
    entry, = api.request(PREFIX + "runs/" + failed)["entries"]
    check(entry.get("agent_uid") == 15151 and entry.get("deployment_step") == "CHECKSUM"
          and any("sha256 mismatch for patchkit-agent" in line for line in entry.get("deployment_log", [])),
          f"Missing unprivileged checksum failure details: {entry}")
    check(downloads() == [MIRROR_URL], f"Unexpected failed unprivileged downloads: {downloads()}")
    docker("exec", container, "test", "!", "-e", REMOTE)
    check(temp_leftovers() == "", f"Checksum failure left temporary files: {temp_leftovers()}")

    # A verified download installs /opt/komari/patchkit-agent as the Agent user.
    docker("cp", BINARY, container + ":/run/patchkit-release")
    docker("exec", container, "chmod", "644", "/run/patchkit-release")
    reset_downloads()
    success, _ = api.run("deploy", [uid])
    entry, = api.request(PREFIX + "runs/" + success)["entries"]
    check(entry["agent_uid"] == 15151 and entry["worker_version"] == VERSION, "Wrong deploying account")
    check(downloads() == [MIRROR_URL], f"Unexpected deploy downloads: {downloads()}")
    verify_install(container, digest, [MIRROR_URL], owner=owner)
    _, versions = api.run("version", [uid])
    check(versions[uid] == VERSION, "Unprivileged Agent could not detect the unified Worker")
    worker_state = next(n["worker"] for n in api.nodes()["nodes"] if n["uuid"] == uid)
    check(worker_state["version"] == VERSION and worker_state["status"] == "current", "Worker state not updated")

    # A matching Worker short-circuits without downloading or changing the binary.
    reset_downloads()
    again, _ = api.run("deploy", [uid])
    entry, = api.request(PREFIX + "runs/" + again)["entries"]
    check(entry["worker_version"] == VERSION and downloads() == [],
          f"Matching Worker was downloaded again: {downloads()}")
    check(temp_leftovers() == "", f"Idempotent deploy left temporary files: {temp_leftovers()}")

    # Until root deploy installs hooks and sudoers, maintenance reports missing permission.
    denied = maintenance("update")
    row = finished(denied)
    check(row["status"] == "failed" and row["error"] == "PERMISSION_REQUIRED",
          f"Missing hooks did not report PERMISSION_REQUIRED: {row}")

    # Failed upgrade checksum keeps the Agent-owned old Worker; retry upgrades in place.
    docker("cp", fixtures / "older-worker", container + ":/run/older-worker")
    docker("exec", container, "install", "-o", "patchkitprobe", "-g", gid, "-m", "0755", "/run/older-worker", REMOTE)
    _, versions = api.run("version", [uid])
    check(versions[uid] == "0.1.5", "Agent did not detect the old unified Worker")
    reset_downloads()
    docker("exec", container, "sh", "-ec", "printf corrupt > /run/patchkit-release")
    failed, _ = api.run("upgrade", [uid], error="DEPLOY_CHECKSUM")
    entry, = api.request(PREFIX + "runs/" + failed)["entries"]
    check(entry.get("agent_uid") == 15151 and entry.get("deployment_step") == "CHECKSUM"
          and any("sha256 mismatch for patchkit-agent" in line for line in entry.get("deployment_log", [])),
          f"Missing unprivileged upgrade checksum details: {entry}")
    check(downloads() == [MIRROR_URL], f"Unexpected failed upgrade downloads: {downloads()}")
    check(docker("exec", container, "sha256sum", REMOTE).split()[0]
          == hashlib.sha256((fixtures / "older-worker").read_bytes()).hexdigest(),
          "Failed upgrade replaced the old Worker")
    check(temp_leftovers() == "", f"Failed upgrade left temporary files: {temp_leftovers()}")
    _, versions = api.run("version", [uid])
    check(versions[uid] == "0.1.5", "Failed upgrade replaced the old Worker version")
    docker("cp", BINARY, container + ":/run/patchkit-release")
    docker("exec", container, "chmod", "644", "/run/patchkit-release")
    reset_downloads()
    _, frames = api.run("upgrade", [uid])
    check(frames[uid] == "PATCHKIT-UPGRADE/1 OK " + digest + " 15151", "Wrong unprivileged upgrade response")
    check(downloads() == [MIRROR_URL], f"Unexpected upgrade downloads: {downloads()}")
    verify_install(container, digest, [MIRROR_URL], owner=owner)
    _, versions = api.run("version", [uid])
    check(versions[uid] == VERSION, "Upgrade did not install the unified Worker")

    # Root deploy installs root-owned hooks and sudoers for the Agent account.
    deployed = docker("exec", container, REMOTE, "deploy")
    check("installed apt maintenance hook: /opt/komari/patchkit/apt-maintenance" in deployed
          and "/etc/sudoers.d/komari-patchkit-patchkitprobe-apt" in deployed,
          f"Root deploy did not install the APT hook: {deployed}")
    for path, mode in ((INSTALL_DIR, "0:0:755"), (INSTALL_DIR + "/run", "0:0:755"),
                       (INSTALL_DIR + "/apt-maintenance", "0:0:755"),
                       ("/etc/sudoers.d/komari-patchkit-patchkitprobe-apt", "0:0:440")):
        actual = docker("exec", container, "stat", "-c", "%u:%g:%a", path).strip()
        check(actual == mode, f"Unexpected hook metadata for {path}: {actual}")
    rules = docker("exec", container, "cat", "/etc/sudoers.d/komari-patchkit-patchkitprobe-apt").splitlines()
    expected_rules = [f"patchkitprobe ALL=(root) NOPASSWD: NOSETENV: {INSTALL_DIR}/apt-maintenance {action}"
                      for action in ("update", "upgrade", "upgrade-package")]
    check(rules == expected_rules, f"Unexpected sudoers rules: {rules}")
    docker("exec", container, "visudo", "-c")
    check(docker("exec", container, "stat", "-c", "%u:%g:%a", "/opt/komari").strip() == owner + ":755",
          "Root deploy changed the Agent-owned parent directory")
    check(docker("exec", container, "stat", "-c", "%u:%g:%a", REMOTE).strip() == owner + ":755",
          "Root deploy changed the Agent-owned Worker")

    # The unprivileged Agent can now read status and run the hook through sudo.
    row = finished(maintenance("status"))
    check(row["status"] == "success" and row["maintenance"] == {"status": "idle"},
          f"Expected idle unified status: {row}")
    run_id = maintenance("update")
    row = finished(run_id)
    check(row["status"] == "success" and row["maintenance"]["status"] == "success"
          and row["maintenance"]["exit_code"] == 0 and row["maintenance"]["action"] == "update"
          and row["maintenance"]["package"] is None, f"Unprivileged APT update failed: {row}")
    for path, mode in ((INSTALL_DIR + "/run/status", "0:0:644"), (INSTALL_DIR + "/run/lock", "0:0:600")):
        actual = docker("exec", container, "stat", "-c", "%u:%g:%a", path).strip()
        check(actual == mode, f"Unexpected run metadata for {path}: {actual}")
    log = api.request(PREFIX + f"nodes/{uid}/logs?run_id={run_id}")
    events = log["events"]
    check(log["run_id"] == run_id and not log["truncated"] and events[0]["stage"] == "starting" and
          events[-1]["stage"] == "finished", "Incomplete unprivileged execution log")
    print("Unprivileged Agent installed the unified Worker and used root-deployed hooks without privilege helper", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True, type=Path, help="Komari 1.7.0 Linux amd64 executable")
    parser.add_argument("--agent", required=True, type=Path, help="Komari Agent 1.7.0 Linux amd64 executable")
    args = parser.parse_args()
    for path in (args.server, args.agent, PLUGIN, BINARY, SOURCE / "__main__.py"):
        check(path.is_file(), f"Missing {path}")
    digest = static_digest(BINARY)
    network = "patchkit-test-" + secrets.token_hex(6)
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as cleanup:
        fixtures = Path(tmp)
        (fixtures / "curl").write_bytes(CURL_SHIM.encode())
        (fixtures / "empty-bus.conf").write_bytes(EMPTY_BUS.encode())
        zipapp.create_archive(SOURCE, fixtures / "reference.pyz", filter=lambda path: path.suffix == ".py")
        net_id = docker("network", "create", network)
        cleanup.callback(docker, "network", "rm", net_id)

        def launch(name, image, *opts):
            container = network + "-" + name
            cid = docker("run", "--platform", "linux/amd64", "-d", "--network", network, "--name", container,
                         *opts, image, "sleep", "infinity")
            cleanup.callback(docker, "rm", "-f", cid)
            return container

        server = launch("server", "ubuntu:24.04", "-p", "127.0.0.1::25774", "-w", "/app")
        docker("cp", args.server, server + ":/app/komari")
        docker("exec", server, "chmod", "755", "/app/komari")
        docker("exec", "-d", server, "/app/komari", "server")
        api = Api("http://" + docker("port", server, "25774/tcp"))
        api.install()
        nodes = {name: launch(name, image) for name, (image, _) in IMAGES.items()}
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(setup_node, node, IMAGES[name][1], fixtures)
                    for name, node in nodes.items()]
            for job in jobs:
                job.result()

        def start_agent(name, node, *flags, user="0"):
            docker("cp", args.agent, node + ":/usr/local/bin/agent")
            docker("exec", node, "chmod", "755", "/usr/local/bin/agent")
            registration = api.request("admin/client/add", {"name": name})
            docker("exec", "-d", "--user", user, "-e", "AGENT_TOKEN",
                   "-e", "PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                   node, "agent", "-e", f"http://{server}:25774",
                   "--disable-auto-update", "--custom-ipv4", "127.0.0.1", "--custom-ipv6", "::1", *flags,
                   token=registration["token"])
            return registration["uuid"]

        containers = {start_agent(name, node): node for name, node in nodes.items()}
        verify(api, containers, digest, fixtures)
        verify_upgrades(api, containers, digest, fixtures)
        apt_id = next(uid for uid, node in containers.items() if node == nodes["apt"])
        dnf_id = next(uid for uid, node in containers.items() if node == nodes["dnf"])
        verify_maintenance(api, apt_id, nodes["apt"])
        verify_dnf_maintenance(api, dnf_id, nodes["dnf"])
        verify_large_response(api, apt_id, nodes["apt"], fixtures)

        # Keep the original two-node inventory intact through the upgrade and transport tests.
        image = IMAGES["apt"][0]
        disabled = start_agent("disabled", launch("disabled", image), "--disable-web-ssh")
        bare = launch("unprivileged", image)
        docker("exec", bare, "useradd", "-M", "-u", "15151", "patchkitprobe")
        limited = start_agent("unprivileged", bare, user="patchkitprobe")
        wait_for("Bare Agent connections", lambda: {disabled, limited} <= {
            n["uuid"] for n in api.nodes()["nodes"] if n["online"]
        })
        api.run("permissions", [disabled], error="REMOTE_DISABLED")
        api.run("permissions", [limited], error="SUDO_MISSING")
        print("Agents without a Worker distinguished disabled remote execution from missing sudo", flush=True)
        # Disposable Ubuntu fixture only. Allow listing policy without a password,
        # but keep authentication mandatory for actually running the command.
        docker("exec", bare, "sh", "-ec",
               "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends sudo",
               timeout=900)
        rule = fixtures / "patchkitprobe"
        rule.write_bytes(b"Defaults:patchkitprobe listpw=never\n"
                         b"patchkitprobe ALL=(root) PASSWD: /usr/bin/apt update\n")
        docker("cp", rule, bare + ":/run/patchkitprobe")
        docker("exec", bare, "install", "-m", "0440", "/run/patchkitprobe", "/etc/sudoers.d/patchkitprobe")
        docker("exec", bare, "visudo", "-c")
        api.run("permissions", [limited], error="APT_PERMISSION_DENIED")
        print("Agent distinguished allowed apt update from denied apt upgrade under real sudo policy", flush=True)
        verify_unified_agent(api, limited, bare, digest, fixtures)
    print("PASS: Ubuntu 24.04 + Rocky Linux 9, temporary containers and network removed")


if __name__ == "__main__":
    main()
