"""Test the shipped CLI and the browser's grant commands in an offline Ubuntu node.

Only the base image build needs network. The disposable test node uses a local
file repository of synthetic, empty packages and has no host mounts.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json
import subprocess
import uuid
import zipfile

from apt_fixture import INITIAL, REPO
from integration import BINARY, PLUGIN, REMOTE, INSTALL_DIR, VERSION, check, docker, wait_for

ACCOUNT = "patchkitprobe"
HELPER = INSTALL_DIR + "/apt-maintenance"
IMAGE = b"""FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends sudo
"""


def generated_commands():
    with zipfile.ZipFile(PLUGIN) as bundle:
        script = bundle.read("pages/apt-grants.js")
        deployment = bundle.read("lib/deployment.js")
        probe = bundle.read("lib/permissions.js")
    # Execute exactly the asset loaded by the admin page, with no DOM or network.
    js = """
const vm = require('node:vm'), fs = require('node:fs')
const [source, deployment, probe] = JSON.parse(fs.readFileSync(0, 'utf8'))
const grant = vm.runInNewContext(source + '\\naptGrantCommand')
const exported = text => vm.runInNewContext(text + '\\nmodule.exports', {module:{}})
for (const user of ['root', '', '-root', 'a\\nb', 'n;false', 'x'.repeat(33)]) {
  require('node:assert').throws(() => grant({user, update:true, upgrade:true, revoke:false}))
}
const commands = []
for (const revoke of [false, true]) for (const mask of [1,2,3]) {
  commands.push(grant({user:'patchkitprobe', update:!!(mask & 1), upgrade:!!(mask & 2), revoke}))
}
const fallback = grant({user:'patchkitprobe', update:true, upgrade:false, revoke:false, standalone:true})
const policy = fallback.split('\\n').slice(1,-1).join('\\n')
require('node:assert').ok(exported(deployment).command.includes('\\n'+policy+'\\nPATCHKIT_POLICY\\n'))
process.stdout.write(JSON.stringify([commands, fallback, policy, exported(probe).permissionCommand, grant({installOnly:true})]))
"""
    inputs = json.dumps([s.decode() for s in (script, deployment, probe)]).encode()
    return json.loads(subprocess.check_output(["node", "-e", js], input=inputs))


def main():
    image = subprocess.check_output(["docker", "build", "--platform", "linux/amd64", "-q", "-"],
                                    input=IMAGE, timeout=900).decode().strip()
    with ExitStack() as cleanup:
        node = docker("run", "--network", "none", "--hostname", "pk-fixture", "--add-host", "pk-fixture:127.0.0.1",
                      "--platform", "linux/amd64", "-d", image, "sleep", "infinity")
        cleanup.callback(docker, "rm", "-f", node)

        def run(*args, user="root", code=0):
            return docker("exec", "--user", user, node, *args, exit_code=code)

        def cli(*args, code=0):
            return run(REMOTE, *args, user=ACCOUNT, code=code)

        def status():
            return json.loads(cli("status"))

        def version(name):
            return run("dpkg-query", "-W", "-f=${Version}", "pkfixture-" + name)

        def policy(verb, allowed):
            run("sudo", "-n", "-k", "-l", "-u", "root", "--", HELPER, verb, user=ACCOUNT, code=0 if allowed else 1)

        run("useradd", "-M", ACCOUNT)
        run("mkdir", "-p", INSTALL_DIR)
        docker("cp", BINARY, node + ":/run/test-worker")
        run("install", "-o", ACCOUNT, "-m", "0755", "/run/test-worker", REMOTE)
        check(status() == {"status": "idle"}, "Fresh worker should report idle without sudo or PackageKit")
        # Supply enough empty upgrades to overflow the Worker's progress window.
        run("sh", "-ec", INITIAL + """
for n in 1 2 3 4 5 6 7 8 9 10; do
    package pkfixture-extra-$n 1
    dpkg -i "$file"
    package pkfixture-extra-$n 2
done
""")
        commands, fallback, setup, probe, install_only = generated_commands()
        grant_index, grant_upgrades, grant_both, revoke_index, revoke_upgrades, revoke_both = commands
        setup_path = f"{INSTALL_DIR}/apt-policy-v{VERSION}.sh"
        run("sh", "-ec", f"cat > {setup_path} <<'PATCHKIT_POLICY'\n{setup}\nPATCHKIT_POLICY")
        existing = run("ls", "-A", "/etc/sudoers.d")
        # Explicitly reject a user-owned binary, then reproduce the documented
        # install regardless of the UID Docker assigned to the copied asset.
        run("sh", "-ec", install_only, code=1)
        run("test", "!", "-e", HELPER)
        run("install", "-o", "root", "-g", "root", "-m", "0755", "/run/test-worker", REMOTE)
        run("sh", "-ec", install_only)
        check(existing == run("ls", "-A", "/etc/sudoers.d"), "Helper installation granted a privilege")
        run("test", "-x", HELPER)
        run("sh", "-ec", grant_index.replace(ACCOUNT, "root"), code=1)
        run("sh", "-ec", fallback)
        run("sh", "-ec", grant_index)
        policy("update", True)
        policy("upgrade", False)
        policy("upgrade-package", False)
        check(run("sh", "-ec", probe, user=ACCOUNT).endswith(" managed denied"), "Wrong index permission")
        cli("upgrade", code=1)
        cli("update", "pkfixture-a", code=1)
        run("sh", "-ec", f"printf '%s\\n' 'not-a-valid-id' | sudo -n -- {HELPER} update", user=ACCOUNT, code=1)
        check(status() == {"status": "idle"}, "Denied or invalid operation wrote a status record")
        # Hold a real index refresh open while a second process requests status.
        # An independent hard timeout keeps the fixture bounded on failure.
        run("sh", "-ec", """cat >/etc/apt/apt.conf.d/99testwait <<'EOF'
APT::Update::Pre-Invoke { "timeout 30 sh -c 'while [ ! -e /run/continue ]; do sleep 0.1; done'"; };
EOF""")
        task = "0123456789012345"
        with ThreadPoolExecutor(max_workers=1) as pool:
            refresh = pool.submit(run, "env", f"PATCHKIT_TASK_ID={task}", REMOTE, "update", user=ACCOUNT)
            try:
                wait_for("running APT task", lambda: status().get("task_id") == task, timeout=15)
                check(status()["status"] == "running", "Missing live status")
                cli("update", code=1)
                check(status()["task_id"] == task, "Contending task overwrote the running snapshot")
            finally:
                run("touch", "/run/continue")
            refresh.result()
        run("rm", "/etc/apt/apt.conf.d/99testwait")
        done = status()
        check(done["task_id"] == task and done["action"] == "update" and done["status"] == "success"
              and done["exit_code"] == 0, "Terminal snapshot did not match the refresh")
        check(any(e["stage"] == "downloading" for e in done["events"]), "Missing APT download progress")
        check("/repo" not in json.dumps(done), "Leaked APT source in status")
        check(version("a") == "1", "Index refresh upgraded a package")
        run("sh", "-ec", grant_upgrades)
        policy("upgrade", True)
        policy("upgrade-package", True)
        check(run("sh", "-ec", probe, user=ACCOUNT).endswith(" managed managed"), "Wrong helper permissions")
        for cmd in (["/usr/bin/apt", "upgrade"], ["/usr/bin/apt-get", "update"], [REMOTE, "upgrade"],
                    [HELPER, "upgrade", "-y"], [HELPER, "verify"]):
            run("sudo", "-n", "-k", "-l", "-u", "root", "--", *cmd, user=ACCOUNT, code=1)
        cli("update", "pkfixture-a=1", code=2)
        cli("update", "pkfixture-fresh", code=1)
        check(status()["status"] == "failed" and status()["exit_code"] == 1, "Uninstalled package error lost")
        cli("update", "pkfixture-a")
        check(version("a") == "2" and version("b") == "1", "Wrong single-package transaction")
        done = status()
        check(done["action"] == "upgrade-package" and done["package"] == "pkfixture-a"
              and str(uuid.UUID(done["task_id"])) == done["task_id"], "Missing local task identity")
        check(any(e["stage"] == "installing" and e["current_package"] == "pkfixture-a"
                  and isinstance(e["progress"], int) for e in done["events"]), "Missing dpkg progress")
        cli("upgrade")
        check(version("b") == "2", "Installed package not upgraded")
        done = status()
        check(len(done["events"]) == 32 and done["events"][-1]["stage"] == "finished"
              and done["events"][0]["stage"] != "starting", "Status event window was not bounded")
        print("Separate grants, live status, bounded progress and both kinds of upgrades passed", flush=True)

        run("sh", "-ec", REPO + """
package pkfixture-b 3
package pkfixture-c 2 'pkfixture-fresh'
package pkfixture-d 2 'pkfixture-b (>= 3)'
""")
        cli("update")
        cli("update", "pkfixture-c", code=100)
        cli("update", "pkfixture-d", code=100)
        check(version("b") == "2" and version("d") == "1", "Single upgrade changed another package")
        check(version("c") == "1", "Unexpected dependency installation")
        run("dpkg-query", "-W", "pkfixture-fresh", code=1)
        # A pin over 1000 can make APT select a lower candidate. Ensure the
        # candidate really changed before checking both upgrade entry points.
        run("sh", "-ec", REPO + """
: > Packages
package pkfixture-a 1
printf 'Package: pkfixture-a\\nPin: version 1\\nPin-Priority: 1100\\n' > /etc/apt/preferences.d/patchkit
""")
        cli("update")
        check("Candidate: 1" in run("apt-cache", "policy", "pkfixture-a"), "Downgrade pin did not take effect")
        cli("update", "pkfixture-a", code=100)
        cli("upgrade", code=100)
        done = status()
        check(done["action"] == "upgrade" and done["status"] == "failed" and done["exit_code"] == 100,
              "APT failure hidden by the helper")
        check(version("a") == "2", "A pinned package was downgraded")
        print("New dependency and pinned downgrades were blocked", flush=True)

        run("sh", "-ec", revoke_index)
        policy("update", False)
        policy("upgrade", True)
        run("sh", "-ec", grant_both)
        run("sh", "-ec", revoke_upgrades)
        policy("update", True)
        policy("upgrade", False)
        policy("upgrade-package", False)
        run("sh", "-ec", revoke_both)
        run("sh", "-ec", revoke_both)
        policy("update", False)
        run("visudo", "-cq")
        foreign = f"/etc/sudoers.d/komari-patchkit-{ACCOUNT}-upgrade"
        run("sh", "-ec", f"echo '# existing policy' > {foreign}; chmod 0440 {foreign}")
        run("sh", "-ec", grant_both, code=1)
        run("sh", "-ec", revoke_upgrades, code=1)
        check(run("cat", foreign) == "# existing policy", "Overwrote an external sudoers entry")
        run("test", "!", "-e", f"/etc/sudoers.d/komari-patchkit-{ACCOUNT}-update")
        print("Independent, repeatable revocation passed", flush=True)


if __name__ == "__main__":
    main()
