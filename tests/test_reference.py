"""No system D-Bus, package database or privileged actions required."""

import json
import subprocess
import sys
import tempfile
import unittest
import zipapp
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

COLLECTOR = Path(__file__).resolve().parent / "reference"
sys.path.insert(0, str(COLLECTOR))
from normalize import candidates, inventory
from packagekit_backend import Backend
from protocol import Failure, MAX_BYTES, PREFIX, encode, result


class NormalizationTests(unittest.TestCase):
    def test_exact_identity_architecture_and_multiple_installed_versions(self):
        key = "kernel;2:6.2-3.el9;x86_64;updates"
        rows = candidates([
            (key, "normal"), (key, "security"), (key, "normal"),
            (key.replace("updates", "another"), "bugfix"),
            (key.replace("x86_64", "aarch64"), "unknown"),
        ])
        installed = [("kernel", "x86_64", v) for v in ("5.9", "5.10", "5.10")]
        data = inventory(rows, installed, {key: "security-system"}, False)
        self.assertEqual(data["counts"], {"updates": 3, "security_marked": 1, "unclassified": 2})
        self.assertEqual(rows[0]["installed"], ["5.9", "5.10"])
        self.assertEqual(rows[0]["candidate"], "2:6.2-3.el9")
        self.assertEqual(rows[0]["classification"], "security")
        self.assertEqual(rows[0]["evidence"], "packagekit.info.security")
        self.assertEqual(rows[1]["evidence"], "packagekit.info.bugfix")
        self.assertEqual(rows[0]["restart"], "security-system")
        self.assertIsNone(data["reboot_required"])
        self.assertIsNone(data["metadata_refreshed_at"])
        self.assertEqual(rows[2]["installed"], [])
        self.assertEqual(rows[2]["classification"], "unknown")
        self.assertIsNone(rows[2]["restart"])

    def test_bad_or_sensitive_id_is_not_echoed(self):
        for key in (None, "", "pkg;3;;", "x;2;arch;https://u:secret@host", "x;2;arch;repo\n"):
            with self.subTest(key=key), self.assertRaisesRegex(Failure, "^PACKAGE_INVALID$"):
                candidates([(key, "unknown")])

    def test_truncation_limits_full_frame_and_keeps_counts(self):
        rows = candidates((f"test-{i};1:3.0~rc;i386;deb/main",
                           "security" if i % 2 == 0 else "normal") for i in range(2000))
        data = inventory(rows, [], {}, True)
        wire = encode(result("scan", "apt", **data))
        self.assertLessEqual(len(wire), MAX_BYTES)
        self.assertEqual(wire.count(b"\n"), 1)
        decoded = json.loads(wire[len(PREFIX):])
        self.assertTrue(decoded["truncated"])
        self.assertTrue(decoded["reboot_required"])
        self.assertEqual(decoded["reboot_source"], "/run/reboot-required")
        self.assertEqual(decoded["counts"], {"updates": 2000, "security_marked": 1000, "unclassified": 1000})
        self.assertGreater(len(decoded["packages"]), 0)
        self.assertEqual(decoded["packages"], rows[:len(decoded["packages"])])


def transaction(items):
    return Mock(get_error_code=lambda: None, get_exit_code=lambda: 1, get_package_array=lambda: items)


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock()
        self.props = {"Roles": (1 << 9) | (1 << 8) | (1 << 17), "BackendName": "apt",
                      "VersionMajor": 1, "VersionMinor": 2, "VersionMicro": 8}
        pk = SimpleNamespace(
            RoleEnum=SimpleNamespace(GET_PACKAGES=5, GET_UPDATE_DETAIL=8, GET_UPDATES=9, RESOLVE=17),
            FilterEnum=SimpleNamespace(INSTALLED=2),
            InfoEnum=SimpleNamespace(INSTALLED=1, SECURITY=8),
            ErrorEnum=SimpleNamespace(NOT_AUTHORIZED=48, NOT_SUPPORTED=3),
            ExitEnum=SimpleNamespace(SUCCESS=1),
            Client=lambda: self.client,
            restart_enum_to_string=lambda x: x,
        )
        gio = Mock()
        gio.bus_get_sync.return_value.call_sync.return_value.unpack.return_value = (self.props,)
        with patch("packagekit_backend._bindings", return_value=(gio, Mock(Error=OSError), pk)):
            self.backend = Backend()

    def test_doctor_checks_real_role_and_query(self):
        self.client.get_updates.return_value = transaction([])
        doctor = self.backend.run("doctor")
        self.assertEqual(doctor["packagekit_version"], "1.2.8")
        self.assertTrue(doctor["capabilities"]["query"])
        self.assertEqual(doctor["capabilities"]["install"], "unknown")
        self.client.set_interactive.assert_called_once_with(False)
        filters, cancel, progress, _ = self.client.get_updates.call_args.args
        self.assertEqual(filters, 0)
        self.assertIs(cancel, self.backend.cancel)
        self.assertTrue(callable(progress))
        self.client.refresh_cache.assert_not_called()
        self.client.update_packages.assert_not_called()

    def test_backend_or_query_not_supported(self):
        self.props["BackendName"] = "yum"
        with self.assertRaisesRegex(Failure, "BACKEND_UNSUPPORTED"):
            self.backend.run("doctor")
        self.props.update(BackendName="dnf", Roles=1 << 8)
        with self.assertRaisesRegex(Failure, "QUERY_UNSUPPORTED"):
            self.backend.run("scan")
        self.client.get_updates.assert_not_called()

    def test_zero_and_multiple_updates(self):
        for backend in ("apt", "dnf", "dnf5"):
            with self.subTest(backend=backend):
                self.props["BackendName"] = backend
                self.client.get_updates.return_value = transaction([])
                self.assertEqual(self.backend.run("scan")["counts"]["updates"], 0)
                key = "openssl;1:3.2.3-1;amd64;updates"
                self.client.get_updates.return_value = transaction([
                    Mock(get_id=lambda: key, get_info=lambda: 8),
                    Mock(get_id=lambda: "libc;1.0-1;amd64;", get_info=lambda: 0),
                ])
                self.client.resolve.return_value = transaction([
                    Mock(get_name=lambda: "openssl", get_arch=lambda: "amd64",
                         get_info=lambda: 1, get_version=lambda: "1:3.1.0-2")
                ])
                details = transaction([])
                details.get_update_detail_array.return_value = [
                    Mock(get_package_id=lambda: key, get_restart=lambda: "system")
                ]
                self.client.get_update_detail.return_value = details
                data = self.backend.run("scan")
                self.assertEqual(self.client.resolve.call_args.args[:2], (4, ["openssl", "libc"]))
                self.assertEqual(data["counts"], {"updates": 2, "security_marked": 1, "unclassified": 1})
                self.assertEqual(data["packages"][0]["installed"], ["1:3.1.0-2"])
                self.assertEqual(data["packages"][0]["restart"], "system")
                self.assertIsNone(data["packages"][1]["restart"])

    def test_optional_queries_fail_without_losing_counts(self):
        self.client.get_updates.return_value = transaction([
            Mock(get_id=lambda: "x;1;arm64;", get_info=lambda: 0)
        ])
        self.client.resolve.return_value = None
        self.client.get_update_detail.return_value = None
        data = self.backend.run("scan")
        self.assertEqual(data["counts"]["updates"], 1)
        self.assertEqual(data["packages"][0]["installed"], [])
        self.assertIsNone(data["packages"][0]["restart"])

    def test_failed_query_never_becomes_zero(self):
        failed = transaction([])
        failed.get_exit_code = lambda: 2
        denied = transaction([])
        denied.get_error_code = lambda: Mock(get_code=lambda: 48)
        for value, code in ((None, "TRANSACTION_FAILED"), (failed, "TRANSACTION_FAILED"),
                            (denied, "NOT_AUTHORIZED"), (transaction(None), "TRANSACTION_FAILED")):
            self.client.get_updates.return_value = value
            with self.assertRaisesRegex(Failure, code):
                self.backend.run("scan")


class ZipappTests(unittest.TestCase):
    def test_isolated_missing_gi_and_invalid_actions(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "patchkit.pyz"
            zipapp.create_archive(COLLECTOR, archive)
            for action, code in (("apply", "INVALID_ACTION"), ("scan", "GI_MISSING"), ("doctor", "GI_MISSING")):
                run = subprocess.run([sys.executable, "-I", "-S", archive, action],
                                     capture_output=True, timeout=10)
                self.assertNotEqual(run.returncode, 0)
                self.assertFalse(run.stderr)
                self.assertTrue(run.stdout.startswith(PREFIX))
                self.assertEqual(run.stdout.count(b"\n"), 1)
                payload = json.loads(run.stdout[len(PREFIX):])
                self.assertEqual(payload["error"]["code"], code)
                self.assertEqual(payload["status"], "error")
                self.assertNotIn("packages", payload)


if __name__ == "__main__":
    unittest.main()
