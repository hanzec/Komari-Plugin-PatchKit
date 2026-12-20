"""Exercise the native Linux amd64 collector via real Komari.

Run after building dist/, from a machine with a local Docker daemon and access
to the Ubuntu and Rocky repositories. No host paths, sockets or buses mounted.
Only the release download is simulated. The v0.1.0 Python reference is built
temporarily for comparison with the installed collector.
"""

import argparse
import hashlib
import http.cookiejar
import json
import os
import secrets
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import zipapp
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / "dist"
PLUGIN = DIST / "komari-plugin-patchkit.zip"
BINARY = DIST / "patchkit-linux-amd64"
SOURCE = Path(__file__).resolve().parent / "reference"
VERSION = "0.1.1"
INSTALL_DIR = "/opt/komari/patchkit"
REMOTE = INSTALL_DIR + "/patchkit"
RELEASE_URL = f"https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v{VERSION}/{BINARY.name}"
# The real release does not exist yet during CI. Serve the staged binary only
# for the exact production curl invocation, inside each disposable node.
CURL_SHIM = r"""#!/bin/sh
set -eu
[ "$#" -eq 11 ]
[ "$1" = -q ] && [ "$2" = -fsSL ] || exit 2
[ "$3" = --proto ] && [ "$4" = '=https' ] || exit 2
[ "$5" = --proto-redir ] && [ "$6" = '=https' ] || exit 2
[ "$7" = --max-time ] && [ "$8" = 75 ] || exit 2
[ "$9" = --output ]
case "${10}" in /opt/komari/patchkit/.patchkit.????????) ;; *) exit 2 ;; esac
[ -f "${10}" ] && [ ! -L "${10}" ] || exit 2
[ "${11}" = "@URL@" ]
printf '%s\n' "${11}" >> /run/patchkit-downloads
cp /run/patchkit-release "${10}"
""".replace("@URL@", RELEASE_URL)
REFERENCE = "/tmp/reference.pyz"
NATIVE = "/run/patchkit-native"
PREFIX = "patchkit/v1/"
IMAGES = {
    "apt": ("ubuntu:24.04",
            "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "
            "dbus packagekit python3-gi gir1.2-packagekitglib-1.0"),
    "dnf": ("rockylinux:9", "dnf install -y dbus-daemon PackageKit PackageKit-glib python3-gobject-base"),
}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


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
        for saved in (dict(defaults, intervalHours=2, jitterMinutes=0, concurrency=1), defaults):
            self.request("admin/plugin/configuration", {"short": "patchkit", "data": saved})
            policy = self.nodes()["policy"]
            check(all(saved[k] == v for k, v in policy.items()), "Settings not applied after reload")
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

    def run(self, action, ids, error=None):
        if action == "deploy":
            submission = self.request(PREFIX + "deployments", {"nodes": ids, "confirmed": True}, status=202)
        else:
            submission = self.request(PREFIX + "scans", {"action": action, "nodes": ids}, status=202)
        run_id = submission["run_id"]

        def finished():
            entries = self.request(PREFIX + "runs/" + run_id)["entries"]
            check(sorted(row["uuid"] for row in entries) == sorted(ids), "Wrong task targets")
            if not all(row["finished_at"] for row in entries):
                return False
            for row in entries:
                check(row["action"] == action and row["run_id"] == run_id and row["task_id"],
                      f"Wrong task identity: {row}")
                check(row["status"] == ("failed" if error else "success") and row["error"] == error,
                      f"Unexpected {action} result: {row}")
            return True

        wait_for(f"Agent {action}", finished, timeout=150)
        return run_id

    def packages(self, uuid, run_id):
        rows = []
        for page in range(1, 100):
            path = f"nodes/{uuid}/packages?snapshot_id={run_id}&page={page}&limit=100"
            data = self.request(PREFIX + path)
            rows.extend(data["packages"])
            if len(rows) == data["total"]:
                return rows
        raise RuntimeError("Unbounded pagination")


def setup_node(container, command, agent, fixtures):
    print(f"Installing dependencies in {container}", flush=True)
    docker("exec", container, "sh", "-ec", command, timeout=900)
    docker("exec", container, "sh", "-ec",
           "dbus-uuidgen --ensure; mkdir -p /run/dbus; dbus-daemon --system --fork")
    docker("cp", agent, container + ":/usr/local/bin/agent")
    docker("cp", fixtures / "curl", container + ":/usr/local/bin/curl")
    docker("cp", BINARY, container + ":/run/patchkit-release")
    docker("cp", fixtures / "reference.pyz", container + ":" + REFERENCE)
    docker("exec", container, "chmod", "755", "/usr/local/bin/agent", "/usr/local/bin/curl")
    docker("exec", container, "chmod", "644", REFERENCE, "/run/patchkit-release")
    docker("exec", container, "test", "!", "-e", REMOTE)


def verify_install(container, digest, attempts):
    downloads = docker("exec", container, "cat", "/run/patchkit-downloads").splitlines()
    check(downloads == [RELEASE_URL] * attempts, f"{container}: unexpected release downloads")
    modes = docker("exec", container, "stat", "-c", "%u:%g:%a", INSTALL_DIR, REMOTE).splitlines()
    check(modes == ["0:0:755", "0:0:755"], f"{container}: incorrect installation permissions: {modes}")
    check(docker("exec", container, "ls", "-A", INSTALL_DIR) == "patchkit", "Unexpected install leftovers")
    check(docker("exec", container, "sha256sum", REMOTE).split()[0] == digest,
          f"{container}: installed binary differs from release")


def isolate_native(container):
    # Isolate the native client without removing libraries used by packagekitd
    # or the test reference. Only the container's own bus socket is shared.
    deps = docker("exec", container, "ldd", REMOTE)
    for unwanted in ("not found", "libpackagekit", "libpython", "libgirepository"):
        check(unwanted not in deps, f"{container}: unexpected runtime dependencies: {deps}")
    libs = [word for word in deps.split() if word.startswith("/")]
    docker("exec", container, "mkdir", "-p", NATIVE + "/run/dbus", NATIVE + "/dev")
    docker("exec", container, "touch", NATIVE + "/dev/null")
    docker("exec", container, "cp", "-L", "--parents", REMOTE, *libs,
           "/etc/passwd", "/etc/group", "/var/lib/dbus/machine-id", NATIVE)
    docker("exec", container, "ln", "-s", "../run", NATIVE + "/var/run")
    docker("exec", container, "sh", "-ec",
           'if [ -f /run/reboot-required ]; then touch "$1/run/reboot-required"; fi', "sh", NATIVE)
    for action in ("doctor", "scan"):
        local(container, action, "chroot", NATIVE, REMOTE, error="BUS_UNAVAILABLE")
    socket = "/run/dbus/system_bus_socket"
    docker("exec", container, "ln", socket, NATIVE + socket)


def local(container, action, *command, error=None):
    frame = docker("exec", container, *command, action, timeout=100 if not error else 10,
                   exit_code=1 if error else 0)
    check(frame.startswith("PATCHKIT/1 ") and "\n" not in frame, "Invalid collector frame")
    payload = json.loads(frame.split(" ", 1)[1])
    check(payload["action"] == action and payload["schema"] == 1, "Wrong collector envelope")
    if error:
        check(payload["status"] == "error" and payload["error"]["code"] == error
              and "counts" not in payload and "packages" not in payload,
              f"{container}: expected {error} for {action}, got {payload}")
    else:
        check(payload["status"] == "ok", f"Collector {action} failed")
    return payload


def package_signatures(rows):
    # Optional restart hints depend on the time-limited GetUpdateDetail call.
    return sorted((r["id"], r["classification"], sorted(r["installed"])) for r in rows)


def compare(container, action):
    baseline = local(container, action, "/usr/bin/python3", "-I", REFERENCE)
    binary = local(container, action, "chroot", NATIVE, REMOTE)
    check(baseline["collector_version"] == "0.1.0" and binary["collector_version"] == VERSION,
          f"{container}: wrong reference or native version")
    for key, value in baseline.items():
        if key not in ("collected_at", "collector_version", "packages"):
            check(binary[key] == value, f"{container} {action}: native/reference {key} mismatch")
    if action == "scan":
        check(package_signatures(binary["packages"]) == package_signatures(baseline["packages"]),
              f"{container}: native/reference packages differ")
    return binary


def verify(api, containers):
    ids = list(containers)
    wait_for("Agent connections", lambda: sorted(n["uuid"] for n in api.nodes()["nodes"] if n["online"])
             == sorted(ids))
    digest = hashlib.sha256(BINARY.read_bytes()).hexdigest()
    api.run("deploy", ids)
    for container in containers.values():
        verify_install(container, digest, 1)
        docker("exec", container, "sh", "-ec", "printf corrupt > /run/patchkit-release")
    api.run("deploy", ids, error="DEPLOY_CHECKSUM")
    for container in containers.values():
        verify_install(container, digest, 2)
        isolate_native(container)
    for node in api.nodes()["nodes"]:
        check(node["doctor"] is None and node["latest"] is None, "Deployment wrote a diagnostic or scan")
    print("Agent install verified on both nodes, bad checksum preserved the installed release", flush=True)

    for action in ("doctor", "scan"):
        with ThreadPoolExecutor(max_workers=2) as pool:
            expected = dict(zip(ids, pool.map(lambda c: compare(c, action), containers.values())))
        run_id = api.run(action, ids)
        for node in api.nodes()["nodes"]:
            uid = node["uuid"]
            baseline = expected[uid]
            actual = node["doctor" if action == "doctor" else "latest"]
            check(actual["snapshot_id"] == run_id, "Incorrect snapshot after " + action)
            check(baseline["backend"] == node["name"], "Unexpected PackageKit backend")
            for key, value in baseline.items():
                if key not in ("collected_at", "packages"):
                    check(actual[key] == value, f"{node['name']} {action}: {key} mismatch")
            if action == "scan":
                rows = api.packages(uid, run_id)
                check(package_signatures(rows) == package_signatures(baseline["packages"]),
                      f"{node['name']}: remote native packages differ")
                history = api.request(PREFIX + f"nodes/{uid}/history")["entries"]
                check([e["action"] for e in history] == ["scan", "doctor", "deploy", "deploy"],
                      "Incomplete deployment and scan history")
            print(node["name"], action, "isolated native client, v0.1.0 reference and Agent matched",
                  actual.get("counts", actual.get("packagekit_version")), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True, type=Path, help="Komari 1.7.0 Linux amd64 executable")
    parser.add_argument("--agent", required=True, type=Path, help="Komari Agent 1.7.0 Linux amd64 executable")
    args = parser.parse_args()
    for path in (args.server, args.agent, PLUGIN, BINARY, SOURCE / "__main__.py"):
        check(path.is_file(), f"Missing {path}")
    network = "patchkit-test-" + secrets.token_hex(6)
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as cleanup:
        fixtures = Path(tmp)
        (fixtures / "curl").write_bytes(CURL_SHIM.encode())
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
            jobs = [pool.submit(setup_node, node, IMAGES[name][1], args.agent, fixtures)
                    for name, node in nodes.items()]
            for job in jobs:
                job.result()
        containers = {}
        for name, node in nodes.items():
            registration = api.request("admin/client/add", {"name": name})
            containers[registration["uuid"]] = node
            docker("exec", "-d", "-e", "AGENT_TOKEN", "-e", "PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                   node, "agent", "-e", f"http://{server}:25774",
                   "--disable-auto-update", "--custom-ipv4", "127.0.0.1", "--custom-ipv6", "::1",
                   token=registration["token"])
        verify(api, containers)
    print("PASS: Ubuntu 24.04 + Rocky Linux 9, temporary containers and network removed")


if __name__ == "__main__":
    main()
