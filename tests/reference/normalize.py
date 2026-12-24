"""Package identity and security evidence, independent of the GI bindings."""

import re

from protocol import Failure

FIELD = re.compile(r"[A-Za-z0-9._+:~^%-]{1,512}")
REPO = re.compile(r"[A-Za-z0-9._+:~^%/-]{0,512}")
RESTARTS = {"none", "application", "session", "system", "security-session", "security-system"}
INFO_EVIDENCE = {
    "security": "packagekit.info.security",
    "important": "packagekit.info.important",
    "critical": "packagekit.info.critical",
    "bugfix": "packagekit.info.bugfix",
    "enhancement": "packagekit.info.enhancement",
    "normal": "packagekit.info.normal",
    "low": "packagekit.info.low",
    "unknown": "packagekit.info.unknown",
}


def candidates(items):
    """Count complete IDs once, keeping affirmative evidence across duplicates."""
    by_id = {}
    for package_id, info in items:
        fields = package_id.split(";") if isinstance(package_id, str) else []
        if (len(fields) != 4 or not all(FIELD.fullmatch(v) for v in fields[:3])
                or not REPO.fullmatch(fields[3]) or "//" in fields[3]):
            raise Failure("PACKAGE_INVALID")
        name, version, arch, _ = fields
        info = info if isinstance(info, str) else ""
        evidence = INFO_EVIDENCE.get(info, "packagekit.info.unknown")
        security = info == "security"
        if package_id in by_id and not security:
            continue
        by_id[package_id] = {
            "id": package_id,
            "name": name,
            "arch": arch,
            "installed": [],
            "candidate": version,
            "classification": "security" if security else "unknown",
            "evidence": evidence,
            "restart": None,
        }
    return list(by_id.values())


def inventory(rows, installed, restarts, reboot_flag):
    versions = {}
    for name, arch, version in installed:
        if isinstance(version, str) and FIELD.fullmatch(version):
            versions.setdefault((name, arch), {})[version] = None
    marked = 0
    for row in rows:
        row["installed"] = list(versions.get((row["name"], row["arch"]), ()))
        restart = restarts.get(row["id"])
        row["restart"] = restart if restart in RESTARTS else None
        marked += row["classification"] == "security"
    return {
        "counts": {
            "updates": len(rows),
            "security_marked": marked,
            "unclassified": len(rows) - marked,
        },
        "packages": rows,
        "truncated": False,
        "reboot_required": True if reboot_flag else None,
        "reboot_source": "/run/reboot-required" if reboot_flag else None,
        "metadata_refreshed_at": None,
    }
