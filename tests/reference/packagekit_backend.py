"""Read-only PackageKit transactions. The only module requiring PyGObject."""

import os
from threading import Timer

from normalize import candidates, inventory
from protocol import Failure

SERVICE = "org.freedesktop.PackageKit"
OBJECT = "/org/freedesktop/PackageKit"
SUPPORTED = {"apt", "aptcc", "dnf", "dnf5"}


def _bindings():
    try:
        import gi
        from gi.repository import Gio, GLib
    except (ImportError, OSError):
        raise Failure("GI_MISSING") from None
    try:
        gi.require_version("PackageKitGlib", "1.0")
        from gi.repository import PackageKitGlib
    except (ImportError, OSError, ValueError):
        raise Failure("TYPELIB_MISSING") from None
    return Gio, GLib, PackageKitGlib


def _progress(*args):
    # Some typelib versions require a non-null callback, even for sync calls.
    pass


def _batches(items, size=64):
    for start in range(0, len(items), size):
        yield items[start:start + size]


class Backend:
    def __init__(self):
        self.gio, self.glib, self.pk = _bindings()
        self.cancel = self.gio.Cancellable()
        self.name = None

    def _error(self, exc, fallback):
        gio, pk = self.gio, self.pk
        # pk-client wraps transaction ErrorEnum codes as 0xff + code.
        if (exc.matches(gio.DBusError.quark(), gio.DBusError.ACCESS_DENIED)
                or exc.matches(gio.DBusError.quark(), gio.DBusError.AUTH_FAILED)
                or exc.matches(gio.io_error_quark(), gio.IOErrorEnum.PERMISSION_DENIED)
                or exc.matches(pk.client_error_quark(), pk.ClientError.FAILED_AUTH)
                or exc.matches(pk.client_error_quark(), 0xff + pk.ErrorEnum.NOT_AUTHORIZED)):
            return Failure("NOT_AUTHORIZED")
        if (exc.matches(pk.client_error_quark(), pk.ClientError.NOT_SUPPORTED)
                or exc.matches(pk.client_error_quark(), 0xff + pk.ErrorEnum.NOT_SUPPORTED)):
            return Failure("QUERY_UNSUPPORTED")
        if exc.matches(pk.client_error_quark(), pk.ClientError.CANNOT_START_DAEMON):
            return Failure("SERVICE_UNAVAILABLE")
        if exc.matches(gio.io_error_quark(), gio.IOErrorEnum.TIMED_OUT):
            return Failure("TIMEOUT")
        return Failure(fallback)

    def _connect(self):
        gio, glib = self.gio, self.glib
        try:
            bus = gio.bus_get_sync(gio.BusType.SYSTEM, self.cancel)
        except glib.Error as exc:
            raise self._error(exc, "BUS_UNAVAILABLE") from None
        try:
            props, = bus.call_sync(
                SERVICE, OBJECT, "org.freedesktop.DBus.Properties", "GetAll",
                glib.Variant("(s)", (SERVICE,)), glib.VariantType.new("(a{sv})"),
                gio.DBusCallFlags.NONE, 10000, self.cancel,
            ).unpack()
        except glib.Error as exc:
            raise self._error(exc, "SERVICE_UNAVAILABLE") from None
        if props.get("BackendName") not in SUPPORTED:
            raise Failure("BACKEND_UNSUPPORTED")
        self.name = props["BackendName"]
        try:
            self.roles = int(props["Roles"])
            self.version = ".".join(str(int(props["Version" + x])) for x in ("Major", "Minor", "Micro"))
        except (KeyError, TypeError, ValueError):
            raise Failure("SERVICE_UNAVAILABLE") from None
        if not self._supports(self.pk.RoleEnum.GET_UPDATES):
            raise Failure("QUERY_UNSUPPORTED")
        self.client = self.pk.Client()
        self.client.set_interactive(False)
        self.client.set_cache_age(0xffffffff)

    def _supports(self, role):
        return bool(self.roles & (1 << int(role)))

    def _transaction(self, method, *args):
        try:
            result = method(*args, self.cancel, _progress, None)
        except self.glib.Error as exc:
            raise self._error(exc, "TRANSACTION_FAILED") from None
        if result is None:
            raise Failure("TRANSACTION_FAILED")
        error = result.get_error_code()
        if error is not None:
            if error.get_code() == self.pk.ErrorEnum.NOT_AUTHORIZED:
                raise Failure("NOT_AUTHORIZED")
            if error.get_code() == self.pk.ErrorEnum.NOT_SUPPORTED:
                raise Failure("QUERY_UNSUPPORTED")
            raise Failure("TRANSACTION_FAILED")
        if result.get_exit_code() != self.pk.ExitEnum.SUCCESS:
            raise Failure("TRANSACTION_FAILED")
        return result

    def _installed(self, rows):
        roles = self.pk.RoleEnum
        installed = 1 << int(self.pk.FilterEnum.INSTALLED)
        if self._supports(roles.RESOLVE):
            names = list(dict.fromkeys(row["name"] for row in rows))
            queries = ((self.client.resolve, installed, batch) for batch in _batches(names))
        elif self._supports(roles.GET_PACKAGES):
            queries = [(self.client.get_packages, installed)]
        else:
            return
        for query in queries:
            try:
                result = self._transaction(*query)
            except Failure:
                # A missing current version does not invalidate GetUpdates.
                return
            for package in result.get_package_array() or ():
                if package.get_info() == self.pk.InfoEnum.INSTALLED:
                    yield package.get_name(), package.get_arch(), package.get_version()

    def _restarts(self, rows):
        hints = {}
        if not self._supports(self.pk.RoleEnum.GET_UPDATE_DETAIL):
            return hints
        for ids in _batches([row["id"] for row in rows], size=16):
            try:
                result = self._transaction(self.client.get_update_detail, ids)
            except Failure:
                break
            for detail in result.get_update_detail_array() or ():
                hints[detail.get_package_id()] = self.pk.restart_enum_to_string(detail.get_restart())
        return hints

    def run(self, action):
        self._connect()
        # doctor verifies that this identity can really complete GetUpdates.
        result = self._transaction(self.client.get_updates, 0)
        if action == "doctor":
            return {
                "packagekit_version": self.version,
                "capabilities": {
                    "query": True,
                    "refresh": "unknown",
                    "detail": self._supports(self.pk.RoleEnum.GET_UPDATE_DETAIL),
                    "simulate": "unknown",
                    "install": "unknown",
                },
            }
        packages = result.get_package_array()
        if packages is None:
            raise Failure("TRANSACTION_FAILED")
        info_names = {}
        for name, nick in (
                ("SECURITY", "security"), ("IMPORTANT", "important"), ("CRITICAL", "critical"),
                ("BUGFIX", "bugfix"), ("ENHANCEMENT", "enhancement"), ("NORMAL", "normal"),
                ("LOW", "low"), ("UNKNOWN", "unknown")):
            if hasattr(self.pk.InfoEnum, name):
                info_names[int(getattr(self.pk.InfoEnum, name))] = nick

        def evidence_info(info):
            try:
                return info_names.get(int(info), "unknown")
            except (TypeError, ValueError):
                return "unknown"

        rows = candidates((p.get_id(), evidence_info(p.get_info())) for p in packages)
        installed = list(self._installed(rows)) if rows else []

        # Some APT backends download changelogs during GetUpdateDetail. Limit
        # this final optional query independently of the main scan deadline.
        detail_budget = Timer(8, self.cancel.cancel)
        detail_budget.start()
        try:
            restarts = self._restarts(rows)
        finally:
            detail_budget.cancel()
        return inventory(rows, installed, restarts, os.path.isfile("/run/reboot-required"))
