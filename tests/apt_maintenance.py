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
POLICY = PLUGIN.with_name("patchkit-apt-policy.sh")
POLICY_PATH = f"{INSTALL_DIR}/scripts/apt-policy-v{VERSION}.sh"
IMAGE = b"""FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends sudo
"""


def generated_commands():
    with zipfile.ZipFile(PLUGIN) as bundle:
        script = bundle.read("pages/apt-grants.js")
        deployment = bundle.read("lib/deployment.js")
        probe = bundle.read("lib/permissions.js")
        check(bundle.read("scripts/patchkit-apt-policy.sh") == POLICY.read_bytes(),
              "Plugin ZIP and Release have different APT policies")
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
const release = grant({user:'patchkitprobe', update:true, upgrade:false, revoke:false, releaseFile:true})
const policy = fallback.split('\\n').slice(1,-1).join('\\n')
require('node:assert').ok(exported(deployment).command.includes('\\n'+policy+'\\nPATCHKIT_POLICY\\n'))
process.stdout.write(JSON.stringify([commands, fallback, policy, exported(probe), grant({installOnly:true}), release]))
"""
    inputs = json.dumps([s.decode() for s in (script, deployment, probe)]).encode()
    commands, fallback, policy, probe, install_only, release = json.loads(
        subprocess.check_output(["node", "-e", js], input=inputs))
    check(POLICY.read_bytes() == (policy + "\n").encode(), "Release policy differs from the plugin's embedded script")
    return commands, fallback, probe["permissionCommand"], install_only, release, probe["resolveWorker"]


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

        def configure(command, *steps, error=None, user="root"):
            result = subprocess.run(["docker", "exec", "--user", user, node, "sh", "-ec", command],
                                    capture_output=True, encoding="utf-8", timeout=60)
            log = result.stderr
            check(result.returncode == (1 if error else 0), f"Unexpected policy status: {log}")
            check(log.startswith("[PatchKit][INFO][ADMIN] "), f"Missing first step: {log}")
            pos = 0
            for step in steps:
                pos = log.find(f"[PatchKit][INFO][{step}] ", pos)
                check(pos >= 0, f"Missing or out-of-order policy step {step}: {log}")
                pos += 1
            if error:
                check(f"[PatchKit][ERROR][{error}] " in log, f"Expected {error}: {log}")
                check(not result.stdout and "[COMPLETE]" not in log, "Failed policy reported success")
            else:
                check("[ERROR]" not in log and "[INFO][COMPLETE]" in log.splitlines()[-1], log)
                check(result.stdout.startswith("PatchKit ") and len(result.stdout.splitlines()) == 1,
                      "Policy diagnostics leaked to stdout")
            return log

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
        commands, fallback, probe, install_only, release, resolve = generated_commands()
        grant_index, grant_upgrades, grant_both, revoke_index, revoke_upgrades, revoke_both = commands
        docker("cp", POLICY, node + ":/run/policy.sh")
        run("install", "-D", "-o", "root", "-g", "root", "-m", "0644", "/run/policy.sh", POLICY_PATH)
        existing = run("ls", "-A", "/etc/sudoers.d")
        configure(f"/bin/sh {POLICY_PATH} install-helper", error="ADMIN_REQUIRED", user=ACCOUNT)
        # Explicitly reject a user-owned binary, then reproduce the documented
        # install regardless of the UID Docker assigned to the copied asset.
        configure(install_only, "REQUEST", "SUDOERS", "LOCK", "VALIDATE_SUDOERS", "WORKER", "CLEANUP",
                  error="PATH_OWNER")
        run("test", "!", "-e", HELPER)
        run("install", "-o", "root", "-g", "root", "-m", "0755", "/run/test-worker", REMOTE)
        configure(install_only, "WORKER", "TOOLS", "HELPER", "HELPER_INSTALLED", "VERIFY", "CLEANUP")
        check(existing == run("ls", "-A", "/etc/sudoers.d"), "Helper installation granted a privilege")
        run("test", "-x", HELPER)
        configure(grant_index.replace(ACCOUNT, "root"), "REQUEST", error="INVALID_ACCOUNT")
        configure(grant_index.replace(ACCOUNT, "missingagent"), "ACCOUNT", error="ACCOUNT_UNKNOWN")
        configure(fallback, "ACCOUNT", "HELPER_EXISTS", "RULE_CHECK", "GRANT", "VERIFY", "VERIFY_RULE")
        configure(grant_index, "RULE_UNCHANGED", "VERIFY_RULE")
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
        configure(grant_upgrades, "GRANT", "VERIFY_RULE", "VERIFY_RULE")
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

        configure(revoke_index, "RULE_CHECK", "REVOKE", "VERIFY")
        policy("update", False)
        policy("upgrade", True)
        configure(grant_both, "GRANT", "RULE_UNCHANGED")
        configure(revoke_upgrades, "REVOKE")
        policy("update", True)
        policy("upgrade", False)
        policy("upgrade-package", False)
        configure(revoke_both, "REVOKE", "RULE_UNCHANGED")
        configure(revoke_both, "RULE_UNCHANGED", "RULE_UNCHANGED")
        policy("update", False)
        run("visudo", "-cq")

        # Migrate a non-root Agent without changing the root-owned Worker.
        uid = run("id", "-u", ACCOUNT)
        private = f"{INSTALL_DIR}/agents/{uid}"
        binary = private + "/patchkit"
        resolve_path = resolve + '\nprintf %s "$worker"'
        run("mkdir", INSTALL_DIR + "/agents")
        run("install", "-d", "-o", ACCOUNT, "-m", "0700", private)
        check(run("sh", "-ec", resolve_path, user=ACCOUNT) == REMOTE, "Empty grant hid the old Worker")
        run("ln", "-s", REMOTE, binary, user=ACCOUNT)
        run("sh", "-ec", resolve_path, user=ACCOUNT, code=126)
        configure(fallback, "ACCOUNT", "WORKER", error="PATH_SYMLINK")
        run("unlink", binary, user=ACCOUNT)
        run("sh", "-ec", f'echo "#!/bin/sh" > {binary}; echo "touch /run/executed" >> {binary}; chmod 700 {binary}',
            user=ACCOUNT)
        check(run("sh", "-ec", resolve_path) == REMOTE, "Root selected an Agent-owned Worker")
        check(run("sh", "-ec", resolve_path, user=ACCOUNT) == binary, "Agent ignored its private Worker")
        run("chmod", "0755", private, user=ACCOUNT)
        run("sh", "-ec", resolve_path, user=ACCOUNT, code=126)
        configure(fallback, "ACCOUNT", "WORKER", error="PATH_MODE")
        run("chmod", "0700", private, user=ACCOUNT)
        run("mv", REMOTE, "/run/shared-worker")
        run("sh", "-ec", resolve + '\n"$worker" --version', code=126)
        run("ln", "-s", binary, REMOTE)
        run("sh", "-ec", resolve + '\n"$worker" --version', code=126)
        run("unlink", REMOTE)
        # No preinstalled APT policy or helper is needed for private-only nodes.
        run("rm", HELPER)
        run("mv", POLICY_PATH, "/patchkit-apt-policy.sh")
        run("sh", "-ec", release)
        run("test", "!", "-e", "/run/executed")
        policy("update", True)
        policy("upgrade", False)
        run("sudo", "-n", "-k", "-l", "-u", "root", "--", binary, "update", user=ACCOUNT, code=1)
        run("cp", "/run/shared-worker", binary, user=ACCOUNT)
        check(json.loads(run("sh", "-ec", resolve + '\n"$worker" status', user=ACCOUNT)) == done,
              "Private Worker did not read the root helper's status")
        run("sh", "-ec", resolve + '\n"$worker" update', user=ACCOUNT)
        private_status = json.loads(run("sh", "-ec", resolve + '\n"$worker" status', user=ACCOUNT))
        check(private_status["action"] == "update" and private_status["status"] == "success",
              "Private Worker could not use its separately granted index refresh")
        run(binary, "upgrade", user=ACCOUNT, code=1)
        run("mv", "/patchkit-apt-policy.sh", POLICY_PATH)
        configure(revoke_index, "REVOKE")
        policy("update", False)
        print("Private-only Worker grant, path isolation and account-specific resolution passed", flush=True)

        foreign = f"/etc/sudoers.d/komari-patchkit-{ACCOUNT}-upgrade"
        run("sh", "-ec", f"echo '# existing policy' > {foreign}; chmod 0440 {foreign}")
        run("rm", HELPER)
        log = configure(grant_both, "HELPER_INSTALLED", "GRANT", "ROLLBACK", "ROLLBACK_RULE",
                        "ROLLBACK_HELPER", "CLEANUP", error="RULE_CONFLICT")
        check(log.index("[RULE_CONFLICT]") < log.index("[ROLLBACK]") and "existing policy" not in log,
              "Rollback diagnostics lost the original error or leaked sudoers contents")
        run("test", "!", "-e", HELPER)
        configure(grant_index, "HELPER_INSTALLED", "GRANT")
        configure(revoke_both, "REVOKE", "ROLLBACK", "ROLLBACK_RULE", error="RULE_CONFLICT")
        policy("update", True)
        configure(revoke_index, "REVOKE")
        configure(revoke_upgrades, error="RULE_CONFLICT")
        check(run("cat", foreign) == "# existing policy", "Overwrote an external sudoers entry")
        run("test", "!", "-e", f"/etc/sudoers.d/komari-patchkit-{ACCOUNT}-update")
        print("Independent, repeatable revocation passed", flush=True)


if __name__ == "__main__":
    main()
