"""The sole wire format emitted by PatchKit's read-only collector."""

import json
from datetime import datetime, timezone

VERSION = "0.1.0"
MAX_BYTES = 64 * 1024
PREFIX = b"PATCHKIT/1 "

MESSAGES = {
    "GI_MISSING": "系统 Python 无法加载 gi，请检查 PyGObject。",
    "TYPELIB_MISSING": "无法加载 PackageKitGlib 1.0 类型库。",
    "BUS_UNAVAILABLE": "无法连接系统 D-Bus。",
    "SERVICE_UNAVAILABLE": "无法读取 PackageKit 服务状态。",
    "BACKEND_UNSUPPORTED": "暂不支持此 PackageKit 后端。",
    "QUERY_UNSUPPORTED": "后端不支持 GetUpdates 查询。",
    "NOT_AUTHORIZED": "当前运行身份未获查询授权。",
    "TRANSACTION_FAILED": "PackageKit 查询事务失败。",
    "PACKAGE_INVALID": "PackageKit 返回的包标识无效或不适合回传。",
    "TIMEOUT": "采集器查询超时。",
    "INTERNAL_ERROR": "采集器内部错误。",
    "INVALID_ACTION": "仅支持 doctor 和 scan。",
}


class Failure(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def result(action, backend=None, *, code=None, **data):
    return {
        "schema": 1,
        "collector_version": VERSION,
        "action": action,
        "status": "error" if code else "ok",
        "backend": backend,
        "collected_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "error": {"code": code, "message": MESSAGES[code]} if code else None,
        **data,
    }


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def encode(payload):
    """Budget the whole line, including prefix and LF. Never split a row."""
    if "packages" in payload:
        rows = payload["packages"]
        base = dict(payload, packages=[], truncated=False)
        remaining = MAX_BYTES - len(PREFIX) - len(_json(base)) - 1
        for row in rows:
            remaining -= len(_json(row)) + bool(base["packages"])
            if remaining < 0:
                base["truncated"] = True
                break
            base["packages"].append(row)
        payload = base
    wire = PREFIX + _json(payload) + b"\n"
    if len(wire) > MAX_BYTES:
        raise Failure("INTERNAL_ERROR")
    return wire
