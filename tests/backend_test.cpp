#include "backend.hpp"
#include "protocol.hpp"

#include <gtest/gtest.h>
#include <packagekit-glib2/packagekit.h>

#include <string>
#include <iterator>
#include <vector>

namespace {
// Keep the real GLib objects, PackageKit results, async callbacks and collector.
// Only calls across the system bus are replaced at link time.
class Backend : public testing::Test {
public:
    static void SetUpTestSuite() {
        // PkClient also creates a background service watcher on construction.
        g_setenv("DBUS_SYSTEM_BUS_ADDRESS", "unix:path=/no/patchkit/test/bus", TRUE);
    }

    void SetUp() override {
        g_object_set_data(G_OBJECT(cancel), "fixture", this);
        pk_results_set_exit_code(updates, PK_EXIT_ENUM_SUCCESS);
        pk_results_set_exit_code(installed, PK_EXIT_ENUM_SUCCESS);
    }

    void TearDown() override {
        g_object_unref(updates);
        g_object_unref(installed);
        g_object_unref(cancel);
    }

    void expect_failure(const char* code, const char* action = "scan") {
        try {
            patchkit::collect(action, backend, cancel);
            FAIL() << "Expected failure " << code;
        } catch (const patchkit::Failure& failure) {
            EXPECT_STREQ(failure.what(), code);
        }
    }

    static void add(PkResults* result, const std::string& id, PkInfoEnum info = PK_INFO_ENUM_NORMAL) {
        g_autoptr(PkPackage) package = pk_package_new();
        ASSERT_TRUE(pk_package_set_id(package, id.c_str(), nullptr));
        pk_package_set_info(package, info);
        ASSERT_TRUE(pk_results_add_package(result, package));
    }

    GCancellable* cancel = g_cancellable_new();
    PkResults* updates = pk_results_new();
    PkResults* installed = pk_results_new();
    std::string backend;
    const char* name = "apt";
    std::string missing;
    PkBitfield roles = pk_bitfield_value(PK_ROLE_ENUM_GET_UPDATES);
    bool no_bus = false, no_service = false;
    GQuark error_domain = 0;
    int error_code = 0;
    unsigned update_calls = 0, package_calls = 0;
    std::vector<std::vector<std::string>> resolve_batches, detail_batches;
    unsigned fail_resolve = 0, fail_detail = 0;
    bool cancel_resolve = false, cancel_detail = false;
};

Backend& fixture(gpointer object) {
    return *static_cast<Backend*>(g_object_get_data(G_OBJECT(object), "fixture"));
}
} // namespace

extern "C" GDBusConnection* __wrap_g_bus_get_sync(GBusType type, GCancellable* cancel, GError** error) {
    EXPECT_EQ(type, G_BUS_TYPE_SYSTEM);
    if (fixture(cancel).no_bus) {
        g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_NOT_FOUND, "missing bus");
        return nullptr;
    }
    return static_cast<GDBusConnection*>(g_object_new(G_TYPE_DBUS_CONNECTION, nullptr));
}

extern "C" GVariant* __wrap_g_dbus_connection_call_sync(
    GDBusConnection*, const gchar* service, const gchar* path, const gchar* interface_name,
    const gchar* method, GVariant* parameters, const GVariantType*, GDBusCallFlags, gint,
    GCancellable* cancel, GError** error) {
    g_autoptr(GVariant) request = g_variant_ref_sink(parameters);
    EXPECT_STREQ(service, PK_DBUS_SERVICE);
    EXPECT_STREQ(path, PK_DBUS_PATH);
    EXPECT_STREQ(interface_name, "org.freedesktop.DBus.Properties");
    EXPECT_STREQ(method, "GetAll");
    const auto& f = fixture(cancel);
    if (f.no_service) {
        g_set_error_literal(error, G_DBUS_ERROR, G_DBUS_ERROR_SERVICE_UNKNOWN, "missing service");
        return nullptr;
    }
    GVariantBuilder props;
    g_variant_builder_init(&props, G_VARIANT_TYPE_VARDICT);
    auto prop = [&](const char* key, GVariant* value) {
        if (f.missing != key) g_variant_builder_add(&props, "{sv}", key, value);
        else g_variant_unref(value);
    };
    prop("BackendName", g_variant_new_string(f.name));
    prop("Roles", g_variant_new_uint64(f.roles));
    prop("VersionMajor", g_variant_new_uint32(1));
    prop("VersionMinor", g_variant_new_uint32(2));
    prop("VersionMicro", g_variant_new_uint32(8));
    return g_variant_ref_sink(g_variant_new("(a{sv})", &props));
}

extern "C" PkResults* __wrap_pk_client_get_updates(PkClient* client, PkBitfield filter,
    GCancellable* cancel, PkProgressCallback, gpointer, GError** error) {
    auto& f = fixture(cancel);
    ++f.update_calls;
    EXPECT_EQ(filter, 0u);
    EXPECT_FALSE(pk_client_get_interactive(client));
    EXPECT_EQ(pk_client_get_cache_age(client), G_MAXUINT);
    if (f.error_domain) {
        g_set_error_literal(error, f.error_domain, f.error_code, "sensitive backend message");
        return nullptr;
    }
    g_object_set_data(G_OBJECT(client), "fixture", &f);
    return g_object_ref(f.updates);
}

extern "C" PkResults* __wrap_pk_client_resolve(PkClient*, PkBitfield filter, gchar** names,
    GCancellable* cancel, PkProgressCallback, gpointer, GError**) {
    EXPECT_EQ(filter, pk_bitfield_value(PK_FILTER_ENUM_INSTALLED));
    auto& f = fixture(cancel);
    f.resolve_batches.emplace_back(names, names + g_strv_length(names));
    if (f.cancel_resolve) g_cancellable_cancel(cancel);
    if (f.resolve_batches.size() == f.fail_resolve) return nullptr;
    return g_object_ref(f.installed);
}

extern "C" PkResults* __wrap_pk_client_get_packages(PkClient*, PkBitfield filter,
    GCancellable* cancel, PkProgressCallback, gpointer, GError**) {
    EXPECT_EQ(filter, pk_bitfield_value(PK_FILTER_ENUM_INSTALLED));
    auto& f = fixture(cancel);
    ++f.package_calls;
    return g_object_ref(f.installed);
}

extern "C" void __wrap_pk_client_get_update_detail_async(PkClient* client, gchar** ids,
    GCancellable* cancel, PkProgressCallback, gpointer, GAsyncReadyCallback ready, gpointer data) {
    auto& f = fixture(client);
    f.detail_batches.emplace_back(ids, ids + g_strv_length(ids));
    g_autoptr(GTask) task = g_task_new(client, cancel, ready, data);
    if (f.cancel_detail) g_cancellable_cancel(f.cancel);
    if (f.detail_batches.size() == f.fail_detail) {
        g_task_return_new_error(task, G_IO_ERROR, G_IO_ERROR_TIMED_OUT, "details unavailable");
        return;
    }
    auto* results = pk_results_new();
    pk_results_set_exit_code(results, PK_EXIT_ENUM_SUCCESS);
    for (; *ids; ++ids) {
        g_autoptr(PkUpdateDetail) hint = pk_update_detail_new();
        g_object_set(hint, "package-id", *ids, "restart", PK_RESTART_ENUM_SECURITY_SYSTEM, nullptr);
        pk_results_add_update_detail(results, hint);
    }
    g_task_return_pointer(task, results, g_object_unref);
}

namespace {
TEST_F(Backend, RejectsInvalidActionsAndUnavailableServicesBeforeQueries) {
    expect_failure("INVALID_ACTION", "install");
    no_bus = true;
    expect_failure("BUS_UNAVAILABLE");
    no_bus = false;
    no_service = true;
    expect_failure("SERVICE_UNAVAILABLE");
    EXPECT_TRUE(backend.empty());
    EXPECT_EQ(update_calls, 0u);
}

TEST_F(Backend, RequiresSupportedBackendCompletePropertiesAndUpdateRole) {
    for (const char* key : {"Roles", "VersionMajor", "VersionMinor", "VersionMicro"}) {
        SCOPED_TRACE(key);
        missing = key;
        expect_failure("SERVICE_UNAVAILABLE");
    }
    missing = "BackendName";
    expect_failure("BACKEND_UNSUPPORTED");
    missing.clear();
    name = "unsupported";
    expect_failure("BACKEND_UNSUPPORTED");
    name = "dnf";
    roles = 0;
    expect_failure("QUERY_UNSUPPORTED", "doctor");
    EXPECT_EQ(backend, "dnf");
    EXPECT_EQ(update_calls, 0u);
}

TEST_F(Backend, DoctorChecksActualQueryAndReportsOnlyAdvertisedDetailCapability) {
    for (bool supported : {false, true}) {
        if (supported) roles |= pk_bitfield_value(PK_ROLE_ENUM_GET_UPDATE_DETAIL);
        const auto result = patchkit::collect("doctor", backend, cancel);
        EXPECT_EQ(result.at("packagekit_version"), "1.2.8");
        EXPECT_EQ(result.at("capabilities").at("detail"), supported);
        EXPECT_EQ(result.at("capabilities").at("query"), true);
        EXPECT_EQ(result.at("capabilities").at("install"), "unknown");
        EXPECT_FALSE(result.contains("packages"));
    }
    EXPECT_EQ(update_calls, 2u);
}

TEST_F(Backend, MapsTransportAndWrappedClientErrorsWithoutExposingDiagnostics) {
    struct Case { GQuark domain; int code; const char* expected; };
    const Case cases[] = {
        {G_DBUS_ERROR, G_DBUS_ERROR_ACCESS_DENIED, "NOT_AUTHORIZED"},
        {G_DBUS_ERROR, G_DBUS_ERROR_AUTH_FAILED, "NOT_AUTHORIZED"},
        {G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED, "NOT_AUTHORIZED"},
        {PK_CLIENT_ERROR, PK_CLIENT_ERROR_FAILED_AUTH, "NOT_AUTHORIZED"},
        {PK_CLIENT_ERROR, 0xff + PK_ERROR_ENUM_NOT_AUTHORIZED, "NOT_AUTHORIZED"},
        {PK_CLIENT_ERROR, PK_CLIENT_ERROR_NOT_SUPPORTED, "QUERY_UNSUPPORTED"},
        {PK_CLIENT_ERROR, 0xff + PK_ERROR_ENUM_NOT_SUPPORTED, "QUERY_UNSUPPORTED"},
        {PK_CLIENT_ERROR, PK_CLIENT_ERROR_CANNOT_START_DAEMON, "SERVICE_UNAVAILABLE"},
        {G_IO_ERROR, G_IO_ERROR_TIMED_OUT, "TIMEOUT"},
        {G_IO_ERROR, G_IO_ERROR_CANCELLED, "TIMEOUT"},
        {PK_CLIENT_ERROR, PK_CLIENT_ERROR_FAILED, "TRANSACTION_FAILED"},
        {PK_CLIENT_ERROR, PK_CLIENT_ERROR_DECLINED_SIMULATION, "TRANSACTION_FAILED"},
        {PK_CLIENT_ERROR, 0xff + PK_ERROR_ENUM_INTERNAL_ERROR, "TRANSACTION_FAILED"},
        {G_IO_ERROR, G_IO_ERROR_NOT_FOUND, "TRANSACTION_FAILED"},
        {G_DBUS_ERROR, G_DBUS_ERROR_SERVICE_UNKNOWN, "TRANSACTION_FAILED"},
    };
    for (auto c : cases) {
        SCOPED_TRACE(c.code);
        error_domain = c.domain;
        error_code = c.code;
        expect_failure(c.expected, "doctor");
    }
}

TEST_F(Backend, RejectsFailedTransactionsInsteadOfReportingZeroUpdates) {
    pk_results_set_exit_code(updates, PK_EXIT_ENUM_FAILED);
    // PackageKit warns about the malformed result before returning a null PkError.
    g_test_expect_message("PackageKit", G_LOG_LEVEL_WARNING, "*failed, but no error code*");
    expect_failure("TRANSACTION_FAILED");
    g_test_assert_expected_messages();
    g_autoptr(PkError) error = pk_error_new();
    pk_results_set_error_code(updates, error);
    g_object_set(error, "code", PK_ERROR_ENUM_NOT_AUTHORIZED, nullptr);
    expect_failure("NOT_AUTHORIZED");
    g_object_set(error, "code", PK_ERROR_ENUM_NOT_SUPPORTED, nullptr);
    expect_failure("QUERY_UNSUPPORTED");
    g_object_set(error, "code", PK_ERROR_ENUM_INTERNAL_ERROR, nullptr);
    expect_failure("TRANSACTION_FAILED");
}

TEST_F(Backend, MapsEveryReportedPackageKitErrorCodeThroughTheSameRules) {
    g_autoptr(PkError) error = pk_error_new();
    pk_results_set_error_code(updates, error);
    for (int value = PK_ERROR_ENUM_UNKNOWN; value < PK_ERROR_ENUM_LAST; ++value) {
        SCOPED_TRACE(value);
        g_object_set(error, "code", static_cast<PkErrorEnum>(value), nullptr);
        const auto* expected = value == PK_ERROR_ENUM_NOT_AUTHORIZED ? "NOT_AUTHORIZED"
                            : value == PK_ERROR_ENUM_NOT_SUPPORTED ? "QUERY_UNSUPPORTED"
                            : "TRANSACTION_FAILED";
        expect_failure(expected);
    }
    EXPECT_EQ(update_calls, static_cast<unsigned>(PK_ERROR_ENUM_LAST));
}

TEST_F(Backend, MapsEveryWrappedPackageKitErrorAndFallsBackForUnmappedCodes) {
    for (int value = PK_ERROR_ENUM_UNKNOWN; value < PK_ERROR_ENUM_LAST; ++value) {
        SCOPED_TRACE(value);
        error_domain = PK_CLIENT_ERROR;
        error_code = 0xff + value;
        const auto* expected = value == PK_ERROR_ENUM_NOT_AUTHORIZED ? "NOT_AUTHORIZED"
                            : value == PK_ERROR_ENUM_NOT_SUPPORTED ? "QUERY_UNSUPPORTED"
                            : "TRANSACTION_FAILED";
        expect_failure(expected, "doctor");
    }
    EXPECT_EQ(update_calls, static_cast<unsigned>(PK_ERROR_ENUM_LAST));
}

TEST_F(Backend, SkipsOptionalLookupsForEmptyScan) {
    roles |= pk_bitfield_value(PK_ROLE_ENUM_GET_PACKAGES) | pk_bitfield_value(PK_ROLE_ENUM_GET_UPDATE_DETAIL);
    const auto result = patchkit::collect("scan", backend, cancel);
    EXPECT_TRUE(result.at("packages").empty());
    EXPECT_EQ(result.at("counts").at("updates"), 0);
    EXPECT_EQ(package_calls, 0u);
    EXPECT_TRUE(detail_batches.empty());
}

TEST_F(Backend, FallsBackToInstalledPackageListAndHonorsArchitectureAndInfo) {
    roles |= pk_bitfield_value(PK_ROLE_ENUM_GET_PACKAGES);
    add(updates, "app;3;amd64;security");
    add(updates, "lib;2;i386;updates", PK_INFO_ENUM_SECURITY);
    add(installed, "app;1;amd64;installed", PK_INFO_ENUM_INSTALLED);
    add(installed, "app;2;amd64;updates", PK_INFO_ENUM_AVAILABLE);
    add(installed, "lib;1;amd64;installed", PK_INFO_ENUM_INSTALLED);
    const auto result = patchkit::collect("scan", backend, cancel);
    const auto& rows = result.at("packages");
    ASSERT_EQ(rows.size(), 2u);
    EXPECT_EQ(rows.at(0).at("installed"), nlohmann::json::array({"1"}));
    EXPECT_EQ(rows.at(0).at("security"), false);
    EXPECT_EQ(rows.at(0).at("evidence"), "packagekit.info.normal");
    EXPECT_TRUE(rows.at(1).at("installed").empty());
    EXPECT_EQ(rows.at(1).at("security"), true);
    EXPECT_EQ(rows.at(1).at("evidence"), "packagekit.info.security");
    EXPECT_EQ(result.at("counts").at("security_marked"), 1);
    EXPECT_EQ(package_calls, 1u);
}

TEST_F(Backend, ReportsActualPackageKitInfoEnumsAsEvidence) {
    struct Case {
        PkInfoEnum info;
        const char* evidence;
        bool security;
    };
    const Case cases[] = {
        {PK_INFO_ENUM_SECURITY, "packagekit.info.security", true},
        {PK_INFO_ENUM_IMPORTANT, "packagekit.info.important", false},
        {PK_INFO_ENUM_CRITICAL, "packagekit.info.critical", false},
        {PK_INFO_ENUM_BUGFIX, "packagekit.info.bugfix", false},
        {PK_INFO_ENUM_ENHANCEMENT, "packagekit.info.enhancement", false},
        {PK_INFO_ENUM_NORMAL, "packagekit.info.normal", false},
        {PK_INFO_ENUM_LOW, "packagekit.info.low", false},
        {PK_INFO_ENUM_UNKNOWN, "packagekit.info.unknown", false},
        {PK_INFO_ENUM_INSTALLED, "packagekit.info.unknown", false},
    };
    for (std::size_t i = 0; i < std::size(cases); ++i) {
        add(updates, "pkg" + std::to_string(i) + ";2;amd64;repo", cases[i].info);
    }
    const auto result = patchkit::collect("scan", backend, cancel);
    const auto& rows = result.at("packages");
    ASSERT_EQ(rows.size(), std::size(cases));
    for (std::size_t i = 0; i < std::size(cases); ++i) {
        SCOPED_TRACE(cases[i].evidence);
        EXPECT_EQ(rows.at(i).at("security"), cases[i].security);
        EXPECT_EQ(rows.at(i).at("evidence"), cases[i].evidence);
    }
    EXPECT_EQ(result.at("counts").at("security_marked"), 1);
    EXPECT_EQ(result.at("counts").at("unclassified"), static_cast<int>(std::size(cases) - 1));
    EXPECT_EQ(update_calls, 1u);
}

TEST_F(Backend, MergesDuplicateIdsWithStickySecurityEvidence) {
    add(updates, "merge;2;amd64;repo", PK_INFO_ENUM_UNKNOWN);
    add(updates, "merge;2;amd64;repo", PK_INFO_ENUM_SECURITY);
    add(updates, "merge;2;amd64;repo", PK_INFO_ENUM_BUGFIX);
    add(updates, "first;2;amd64;repo", PK_INFO_ENUM_BUGFIX);
    add(updates, "first;2;amd64;repo", PK_INFO_ENUM_NORMAL);
    add(updates, "stay;2;amd64;repo", PK_INFO_ENUM_SECURITY);
    add(updates, "stay;2;amd64;repo", PK_INFO_ENUM_IMPORTANT);
    const auto result = patchkit::collect("scan", backend, cancel);
    const auto& rows = result.at("packages");
    ASSERT_EQ(rows.size(), 3u);
    EXPECT_EQ(rows.at(0).at("security"), true);
    EXPECT_EQ(rows.at(0).at("evidence"), "packagekit.info.security");
    EXPECT_EQ(rows.at(1).at("security"), false);
    EXPECT_EQ(rows.at(1).at("evidence"), "packagekit.info.bugfix");
    EXPECT_EQ(rows.at(2).at("security"), true);
    EXPECT_EQ(rows.at(2).at("evidence"), "packagekit.info.security");
    EXPECT_EQ(result.at("counts").at("security_marked"), 2);
    EXPECT_EQ(result.at("counts").at("unclassified"), 1);
}

TEST_F(Backend, TreatsNullPackageKitInfoAsUnknownEvidence) {
    add(updates, "invalid-info;2;amd64;repo", static_cast<PkInfoEnum>(PK_INFO_ENUM_LAST));
    const auto result = patchkit::collect("scan", backend, cancel);
    const auto& rows = result.at("packages");
    ASSERT_EQ(rows.size(), 1u);
    EXPECT_EQ(rows.at(0).at("security"), false);
    EXPECT_EQ(rows.at(0).at("evidence"), "packagekit.info.unknown");
}

TEST_F(Backend, BatchesUniqueNamesAndKeepsCandidatesWhenSecondLookupFails) {
    roles |= pk_bitfield_value(PK_ROLE_ENUM_RESOLVE) | pk_bitfield_value(PK_ROLE_ENUM_GET_PACKAGES);
    for (int i = 0; i < 65; ++i) add(updates, "app" + std::to_string(i) + ";2;amd64;repo");
    add(updates, "app0;2;i386;repo");
    add(installed, "app0;1;amd64;installed", PK_INFO_ENUM_INSTALLED);
    fail_resolve = 2;
    const auto result = patchkit::collect("scan", backend, cancel);
    ASSERT_EQ(resolve_batches.size(), 2u);
    EXPECT_EQ(resolve_batches[0].size(), 64u);
    EXPECT_EQ(resolve_batches[1], std::vector<std::string>{"app64"});
    EXPECT_EQ(package_calls, 0u);
    EXPECT_EQ(result.at("packages").size(), 66u);
    EXPECT_EQ(result.at("packages").at(0).at("installed"), nlohmann::json::array({"1"}));
    EXPECT_TRUE(result.at("packages").at(65).at("installed").empty());
}

TEST_F(Backend, KeepsEarlierRestartHintsWhenOptionalDetailQueryFails) {
    roles |= pk_bitfield_value(PK_ROLE_ENUM_GET_UPDATE_DETAIL);
    for (int i = 0; i < 17; ++i) add(updates, "app" + std::to_string(i) + ";2;amd64;repo");
    fail_detail = 2;
    const auto result = patchkit::collect("scan", backend, cancel);
    ASSERT_EQ(detail_batches.size(), 2u);
    EXPECT_EQ(detail_batches[0].size(), 16u);
    EXPECT_EQ(detail_batches[1], std::vector<std::string>{"app16;2;amd64;repo"});
    const auto& rows = result.at("packages");
    ASSERT_EQ(rows.size(), 17u);
    EXPECT_EQ(rows.at(15).at("restart"), "security-system");
    EXPECT_TRUE(rows.at(16).at("restart").is_null());
}

TEST_F(Backend, HonorsCancellationBeforeFirstQuery) {
    g_cancellable_cancel(cancel);
    expect_failure("TIMEOUT");
    EXPECT_EQ(update_calls, 0u);
}

TEST_F(Backend, CancellationDuringOptionalLookupAbortsWholeScan) {
    roles |= pk_bitfield_value(PK_ROLE_ENUM_RESOLVE);
    add(updates, "app;2;amd64;repo");
    cancel_resolve = true;
    expect_failure("TIMEOUT");
    EXPECT_EQ(resolve_batches.size(), 1u);
}

TEST_F(Backend, CancellationWithOutstandingDetailCallbackAbortsWholeScan) {
    roles |= pk_bitfield_value(PK_ROLE_ENUM_GET_UPDATE_DETAIL);
    add(updates, "app;2;amd64;repo");
    cancel_detail = true;
    expect_failure("TIMEOUT");
    EXPECT_EQ(detail_batches.size(), 1u);
    // Dispatch the outstanding callback after collect() has left the stack.
    while (g_main_context_iteration(nullptr, FALSE)) {}
}
} // namespace
