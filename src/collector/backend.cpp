#include "backend.hpp"
#include "protocol.hpp"

#include <algorithm>
#include <optional>
#include <set>
#include <string_view>
#include <vector>

#include <packagekit-glib2/packagekit.h>

namespace patchkit {
namespace {

// Single mapping from PackageKit transaction errors to stable collector codes.
// Direct PkResults errors and wrapped client errors both go through here.
std::optional<std::string_view> pk_error_code(PkErrorEnum code) {
    switch (code) {
    case PK_ERROR_ENUM_NOT_AUTHORIZED: return error_code::not_authorized;
    case PK_ERROR_ENUM_NOT_SUPPORTED: return error_code::query_unsupported;
    default: return std::nullopt;
    }
}

// Translate transport and client errors that carry a stable meaning. Anything
// else falls back to the caller's context-specific code.
std::optional<std::string_view> mapped_error(const GError* error) {
    // pk-client also wraps transaction errors as 0xff + PkErrorEnum.
    for (const auto code : {PK_ERROR_ENUM_NOT_AUTHORIZED, PK_ERROR_ENUM_NOT_SUPPORTED}) {
        if (g_error_matches(error, PK_CLIENT_ERROR, 0xff + code)) return pk_error_code(code);
    }
    if (g_error_matches(error, G_DBUS_ERROR, G_DBUS_ERROR_ACCESS_DENIED) ||
        g_error_matches(error, G_DBUS_ERROR, G_DBUS_ERROR_AUTH_FAILED) ||
        g_error_matches(error, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED) ||
        g_error_matches(error, PK_CLIENT_ERROR, PK_CLIENT_ERROR_FAILED_AUTH)) {
        return error_code::not_authorized;
    }
    if (g_error_matches(error, PK_CLIENT_ERROR, PK_CLIENT_ERROR_NOT_SUPPORTED)) {
        return error_code::query_unsupported;
    }
    if (g_error_matches(error, PK_CLIENT_ERROR, PK_CLIENT_ERROR_CANNOT_START_DAEMON)) {
        return error_code::service_unavailable;
    }
    if (g_error_matches(error, G_IO_ERROR, G_IO_ERROR_TIMED_OUT) ||
        g_error_matches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
        return error_code::timeout;
    }
    return std::nullopt;
}

[[noreturn]] void fail(const GError* error, std::string_view fallback) {
    if (const auto mapped = mapped_error(error)) throw Failure(*mapped);
    throw Failure(fallback);
}

struct Service {
    PkBitfield roles;
    std::string version;

    bool supports(PkRoleEnum role) const { return pk_bitfield_contain(roles, role); }
};

Service connect(std::string& backend, GCancellable* cancel) {
    g_autoptr(GError) error = nullptr;
    g_autoptr(GDBusConnection) bus = g_bus_get_sync(G_BUS_TYPE_SYSTEM, cancel, &error);
    if (!bus) fail(error, error_code::bus_unavailable);
    g_autoptr(GVariant) reply = g_dbus_connection_call_sync(
        bus, PK_DBUS_SERVICE, PK_DBUS_PATH, "org.freedesktop.DBus.Properties", "GetAll",
        g_variant_new("(s)", PK_DBUS_INTERFACE), G_VARIANT_TYPE("(a{sv})"),
        G_DBUS_CALL_FLAGS_NONE, 10000, cancel, &error);
    if (!reply) fail(error, error_code::service_unavailable);

    g_autoptr(GVariant) props = g_variant_get_child_value(reply, 0);
    const gchar* name = nullptr;
    if (!g_variant_lookup(props, "BackendName", "&s", &name) || !supported_backend(name)) {
        throw Failure(error_code::backend_unsupported);
    }
    backend = name;
    guint64 roles;
    guint32 major, minor, micro;
    if (!g_variant_lookup(props, "Roles", "t", &roles) ||
        !g_variant_lookup(props, "VersionMajor", "u", &major) ||
        !g_variant_lookup(props, "VersionMinor", "u", &minor) ||
        !g_variant_lookup(props, "VersionMicro", "u", &micro)) {
        throw Failure(error_code::service_unavailable);
    }
    return {roles, std::to_string(major) + "." + std::to_string(minor) + "." + std::to_string(micro)};
}

template<typename Method, typename... Args>
PkResults* transaction(PkClient* client, GCancellable* cancel, Method method, Args... args) {
    if (g_cancellable_is_cancelled(cancel)) throw Failure(error_code::timeout);
    g_autoptr(GError) error = nullptr;
    g_autoptr(PkResults) result = method(client, args..., cancel, nullptr, nullptr, &error);
    if (g_cancellable_is_cancelled(cancel)) throw Failure(error_code::timeout);
    if (!result) fail(error, error_code::transaction_failed);
    g_autoptr(PkError) code = pk_results_get_error_code(result);
    if (code) {
        throw Failure(pk_error_code(pk_error_get_code(code)).value_or(error_code::transaction_failed));
    }
    if (pk_results_get_exit_code(result) != PK_EXIT_ENUM_SUCCESS) {
        throw Failure(error_code::transaction_failed);
    }
    return g_steal_pointer(&result);
}

// PackageKit expects a null-terminated gchar**. The strings outlive each call.
std::vector<gchar*> batch(std::vector<std::string>& items, std::size_t start, std::size_t size) {
    std::vector<gchar*> args;
    for (auto i = start; i < std::min(start + size, items.size()); ++i) {
        args.push_back(items[i].data());
    }
    args.push_back(nullptr);
    return args;
}

void add_installed(Inventory& inventory, PkResults* result) {
    g_autoptr(GPtrArray) packages = pk_results_get_package_array(result);
    if (!packages) return;
    for (guint i = 0; i < packages->len; ++i) {
        auto* package = PK_PACKAGE(g_ptr_array_index(packages, i));
        if (pk_package_get_info(package) != PK_INFO_ENUM_INSTALLED) continue;
        const auto* name = pk_package_get_name(package);
        const auto* arch = pk_package_get_arch(package);
        const auto* version = pk_package_get_version(package);
        if (name && arch && version) inventory.installed(name, arch, version);
    }
}

void installed_versions(Inventory& inventory, PkClient* client, const Service& service, GCancellable* cancel) {
    const auto filter = pk_bitfield_value(PK_FILTER_ENUM_INSTALLED);
    try {
        if (service.supports(PK_ROLE_ENUM_RESOLVE)) {
            std::set<std::string> seen;
            std::vector<std::string> names;
            for (const auto& row : inventory.rows()) {
                if (seen.insert(row.name).second) names.push_back(row.name);
            }
            for (std::size_t i = 0; i < names.size(); i += 64) {
                auto args = batch(names, i, 64);
                g_autoptr(PkResults) result = transaction(client, cancel, pk_client_resolve, filter, args.data());
                add_installed(inventory, result);
            }
        } else if (service.supports(PK_ROLE_ENUM_GET_PACKAGES)) {
            g_autoptr(PkResults) result = transaction(client, cancel, pk_client_get_packages, filter);
            add_installed(inventory, result);
        }
    } catch (const Failure&) {
        // Current versions are optional. Keep successful batches and all update candidates.
        if (g_cancellable_is_cancelled(cancel)) throw;
    }
}

void detail_ready(GObject* source, GAsyncResult* result, gpointer data) {
    // The transaction may outlive the scan's detail budget. The callback owns
    // a reference to its task and never accesses the caller's stack.
    g_autoptr(GTask) task = G_TASK(data);
    auto* details = pk_client_generic_finish(PK_CLIENT(source), result, nullptr);
    g_task_return_pointer(task, details, details ? g_object_unref : nullptr);
}

void restart_hints(Inventory& inventory, PkClient* client, GCancellable* cancel) {
    std::vector<std::string> ids;
    for (const auto& row : inventory.rows()) ids.push_back(row.id);

    // APT may download changelogs here. Use one deadline for all batches and
    // stop waiting even if the daemon does not acknowledge cancellation.
    g_autoptr(GCancellable) local = g_cancellable_new();
    g_autoptr(GSource) deadline = g_timeout_source_new(8000);
    g_autoptr(GSource) cancelled = g_cancellable_source_new(cancel);
    g_source_set_callback(deadline, [](gpointer) -> gboolean { return G_SOURCE_REMOVE; }, nullptr, nullptr);
    g_source_set_dummy_callback(cancelled);
    g_source_attach(deadline, nullptr);
    g_source_attach(cancelled, nullptr);
    for (std::size_t i = 0; i < ids.size(); i += 16) {
        auto args = batch(ids, i, 16);
        g_autoptr(GTask) pending = g_task_new(nullptr, nullptr, nullptr, nullptr);
        pk_client_get_update_detail_async(client, args.data(), local, nullptr, nullptr,
                                          detail_ready, g_object_ref(pending));
        while (!g_task_get_completed(pending) && !g_source_is_destroyed(deadline) &&
               !g_cancellable_is_cancelled(cancel)) {
            g_main_context_iteration(nullptr, TRUE);
        }
        if (!g_task_get_completed(pending)) {
            g_cancellable_cancel(local);
            break;
        }
        g_autoptr(PkResults) result = static_cast<PkResults*>(g_task_propagate_pointer(pending, nullptr));
        if (!result || pk_results_get_exit_code(result) != PK_EXIT_ENUM_SUCCESS) break;
        g_autoptr(GPtrArray) details = pk_results_get_update_detail_array(result);
        if (!details) break;
        for (guint j = 0; j < details->len; ++j) {
            auto* detail = PK_UPDATE_DETAIL(g_ptr_array_index(details, j));
            const auto* id = pk_update_detail_get_package_id(detail);
            const auto* restart = pk_restart_enum_to_string(pk_update_detail_get_restart(detail));
            if (id && restart) inventory.restart(id, restart);
        }
    }
    g_source_destroy(cancelled);
    g_source_destroy(deadline);
}

} // namespace

nlohmann::json collect(const std::string& action, std::string& backend, GCancellable* cancel) {
    if (action != "doctor" && action != "scan") throw Failure(error_code::invalid_action);
    const auto service = connect(backend, cancel);
    if (!service.supports(PK_ROLE_ENUM_GET_UPDATES)) throw Failure(error_code::query_unsupported);
    g_autoptr(PkClient) client = pk_client_new();
    pk_client_set_interactive(client, FALSE);
    pk_client_set_cache_age(client, G_MAXUINT);

    // Verify GetUpdates with the current identity, including for doctor.
    g_autoptr(PkResults) updates = transaction(client, cancel, pk_client_get_updates, PkBitfield{0});
    const bool detail = service.supports(PK_ROLE_ENUM_GET_UPDATE_DETAIL);
    if (action == "doctor") {
        return {
            {"packagekit_version", service.version},
            {"capabilities", {{"query", true}, {"refresh", "unknown"}, {"detail", detail},
                              {"simulate", "unknown"}, {"install", "unknown"}}},
        };
    }

    g_autoptr(GPtrArray) packages = pk_results_get_package_array(updates);
    if (!packages) throw Failure(error_code::transaction_failed);
    Inventory inventory;
    for (guint i = 0; i < packages->len; ++i) {
        auto* package = PK_PACKAGE(g_ptr_array_index(packages, i));
        const auto* id = pk_package_get_id(package);
        if (!id) throw Failure(error_code::package_invalid);
        const gchar* info = pk_info_enum_to_string(pk_package_get_info(package));
        inventory.candidate(id, info ? info : "");
    }
    if (!inventory.rows().empty()) {
        installed_versions(inventory, client, service, cancel);
        if (detail) restart_hints(inventory, client, cancel);
    }
    if (g_cancellable_is_cancelled(cancel)) throw Failure(error_code::timeout);
    return inventory.finish(g_file_test("/run/reboot-required", G_FILE_TEST_IS_REGULAR));
}

} // namespace patchkit
