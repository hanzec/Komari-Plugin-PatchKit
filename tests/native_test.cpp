#include "protocol.hpp"

#include <gtest/gtest.h>

#include <algorithm>
#include <fstream>
#include <limits>
#include <string>
#include <utility>

namespace {
using nlohmann::json;
using patchkit::Failure;
using patchkit::Inventory;
using patchkit::frame;

json decode(const std::string& wire, std::size_t limit_kib = 4096) {
    const std::string prefix = "PATCHKIT/2 ";
    EXPECT_LE(wire.size(), limit_kib * 1024);
    EXPECT_EQ(wire.substr(0, prefix.size()), prefix);
    EXPECT_EQ(wire.find('\n'), wire.size() - 1);
    auto data = json::parse(wire.substr(prefix.size()));
    EXPECT_EQ(data.at("schema"), 2);
    EXPECT_EQ(data.at("collector_version"), PATCHKIT_VERSION);
    const auto time = data.at("collected_at").get<std::string>();
    EXPECT_EQ(time.size(), 20u);
    EXPECT_EQ(time.at(10), 'T');
    EXPECT_EQ(time.at(19), 'Z');
    return data;
}

template<typename F>
void expect_failure(const char* expected, F operation) {
    try {
        operation();
        FAIL() << "Expected patchkit::Failure with code " << expected;
    } catch (const Failure& error) {
        EXPECT_STREQ(error.what(), expected);
    }
}

void expect_example(const std::string& name, const std::string& wire) {
    const auto path = std::string(PATCHKIT_EXAMPLE_DIR) + "/" + name + "-v2.json";
    std::ifstream file(path);
    ASSERT_TRUE(file) << path;
    auto expected = json::parse(file);
    const auto actual = decode(wire);
    // The shared examples also exercise the previous Worker's wire format.
    expected.at("collector_version") = PATCHKIT_VERSION;
    expected.at("collected_at") = actual.at("collected_at");
    EXPECT_EQ(actual, expected) << path;
}

TEST(ProtocolExampleTest, AptScan) {
    Inventory inventory;
    const std::string id = "demo-lib;1.2.4;amd64;example-security";
    inventory.candidate(id, "security");
    inventory.candidate("demo-common;2:1.0~rc2-1;all;example-updates", "normal");
    inventory.installed("demo-lib", "amd64", "1.2.3");
    inventory.restart(id, "session");
    expect_example("apt", frame("scan", "apt", inventory.finish(false)));
}

TEST(ProtocolExampleTest, DnfScan) {
    Inventory inventory;
    const std::string id = "kernel-core;1:5.14.0-3.el9;x86_64;baseos";
    inventory.candidate(id, "normal");
    inventory.installed("kernel-core", "x86_64", "1:5.14.0-1.el9");
    inventory.installed("kernel-core", "x86_64", "1:5.14.0-2.el9");
    inventory.restart(id, "system");
    expect_example("dnf", frame("scan", "dnf", inventory.finish(false)));
}

TEST(ProtocolExampleTest, Doctor) {
    const json doctor = {
        {"packagekit_version", "1.2.8"},
        {"capabilities", {{"query", true}, {"detail", true}, {"refresh", "unknown"},
                          {"install", "unknown"}, {"simulate", "unknown"}}},
    };
    expect_example("doctor", frame("doctor", "apt", doctor));
}

TEST(ProtocolExampleTest, BusUnavailable) {
    expect_example("error", frame("scan", "", Failure("BUS_UNAVAILABLE")));
}

TEST(InventoryTest, UsesFullIdForSecurityAndRestartButNameAndArchitectureForVersions) {
    Inventory inventory;
    const std::string id = "kernel;2:6.2-3.el9;x86_64;updates";
    inventory.candidate(id, "normal");
    inventory.candidate(id, "security");
    inventory.candidate(id, "normal");
    inventory.candidate("kernel;2:6.2-3.el9;x86_64;another", "bugfix");
    inventory.candidate("kernel;2:6.2-3.el9;aarch64;updates", "enhancement");
    ASSERT_EQ(inventory.rows().size(), 3u);
    for (auto version : {"5.9", "5.10", "5.9", "invalid\n", ""}) {
        inventory.installed("kernel", "x86_64", version);
    }
    inventory.installed("other", "aarch64", "1");
    inventory.restart(id, "security-system");
    inventory.restart("kernel;2:6.2-3.el9;x86_64;another", "private text");
    inventory.restart("kernel;2:6.2-3.el9;x86_64;unknown", "session");

    const auto data = inventory.finish(false);
    EXPECT_EQ(data.at("counts"), (json{{"updates", 3}, {"security_marked", 1}, {"unclassified", 2}}));
    EXPECT_TRUE(data.at("reboot_required").is_null());
    EXPECT_TRUE(data.at("reboot_source").is_null());
    EXPECT_TRUE(data.at("metadata_refreshed_at").is_null());
    const auto& rows = data.at("packages");
    ASSERT_EQ(rows.size(), 3u);
    EXPECT_EQ(rows.at(0), (json{
        {"id", id}, {"installed", {"5.9", "5.10"}}, {"security", true}, {"restart", "security-system"},
        {"evidence", "packagekit.info.security"},
    }));
    EXPECT_EQ(rows.at(1).at("installed"), rows.at(0).at("installed"));
    EXPECT_TRUE(rows.at(1).at("restart").is_null());
    EXPECT_EQ(rows.at(1).at("evidence"), "packagekit.info.bugfix");
    EXPECT_EQ(rows.at(2), (json{
        {"id", "kernel;2:6.2-3.el9;aarch64;updates"}, {"installed", json::array()},
        {"security", false}, {"restart", nullptr}, {"evidence", "packagekit.info.enhancement"},
    }));
}

TEST(InventoryTest, FinishClearsAllStateBeforeReusingAnId) {
    Inventory inventory;
    const std::string id = "app;2;amd64;";
    inventory.candidate(id, "security");
    inventory.installed("app", "amd64", "1");
    inventory.restart(id, "system");
    inventory.finish(true);
    EXPECT_TRUE(inventory.rows().empty());
    inventory.candidate(id, "normal");
    Inventory fresh;
    fresh.candidate(id, "normal");
    EXPECT_EQ(inventory.finish(false), fresh.finish(false));
}

TEST(InventoryTest, ReportsActualInfoEnumAsEvidence) {
    struct Case {
        const char* info;
        const char* evidence;
        bool security;
    };
    const Case cases[] = {
        {"security", "packagekit.info.security", true},
        {"important", "packagekit.info.important", false},
        {"critical", "packagekit.info.critical", false},
        {"bugfix", "packagekit.info.bugfix", false},
        {"enhancement", "packagekit.info.enhancement", false},
        {"normal", "packagekit.info.normal", false},
        {"low", "packagekit.info.low", false},
        {"unknown", "packagekit.info.unknown", false},
        {"", "packagekit.info.unknown", false},
        {"unmarked", "packagekit.info.unknown", false},
        {"installed", "packagekit.info.unknown", false},
        {"Security", "packagekit.info.unknown", false},
        {"normal;extra", "packagekit.info.unknown", false},
        {"normal ", "packagekit.info.unknown", false},
    };
    for (const auto& c : cases) {
        SCOPED_TRACE(c.info);
        Inventory inventory;
        inventory.candidate("pkg;1;amd64;repo", c.info);
        ASSERT_EQ(inventory.rows().size(), 1u);
        EXPECT_STREQ(inventory.rows().at(0).evidence, c.evidence);
        const auto row = inventory.finish(false).at("packages").at(0);
        EXPECT_EQ(row.at("security"), c.security);
        EXPECT_EQ(row.at("evidence"), c.evidence);
    }
}

TEST(InventoryTest, DuplicateIdsKeepSecurityEvidenceStickyAndPreserveOtherFirstEvidence) {
    Inventory inventory;
    inventory.candidate("merge;1;amd64;repo", "unknown");
    inventory.candidate("merge;1;amd64;repo", "security");
    inventory.candidate("merge;1;amd64;repo", "bugfix");
    inventory.candidate("first;1;amd64;repo", "bugfix");
    inventory.candidate("first;1;amd64;repo", "normal");
    inventory.candidate("first;1;amd64;repo", "security");
    inventory.candidate("stay;1;amd64;repo", "security");
    inventory.candidate("stay;1;amd64;repo", "important");
    inventory.candidate("plain;1;amd64;repo", "normal");
    inventory.candidate("plain;1;amd64;repo", "bugfix");

    const auto data = inventory.finish(false);
    EXPECT_EQ(data.at("counts"), (json{{"updates", 4}, {"security_marked", 3}, {"unclassified", 1}}));
    const auto& rows = data.at("packages");
    ASSERT_EQ(rows.size(), 4u);
    EXPECT_EQ(rows.at(0), (json{{"id", "merge;1;amd64;repo"}, {"installed", json::array()},
                                {"security", true}, {"restart", nullptr},
                                {"evidence", "packagekit.info.security"}}));
    EXPECT_EQ(rows.at(1), (json{{"id", "first;1;amd64;repo"}, {"installed", json::array()},
                                {"security", true}, {"restart", nullptr},
                                {"evidence", "packagekit.info.security"}}));
    EXPECT_EQ(rows.at(2), (json{{"id", "stay;1;amd64;repo"}, {"installed", json::array()},
                                {"security", true}, {"restart", nullptr},
                                {"evidence", "packagekit.info.security"}}));
    EXPECT_EQ(rows.at(3), (json{{"id", "plain;1;amd64;repo"}, {"installed", json::array()},
                                {"security", false}, {"restart", nullptr},
                                {"evidence", "packagekit.info.normal"}}));
}

TEST(InventoryTest, PreservesSupportedRestartHints) {
    for (const auto* hint : {"none", "application", "session", "system", "security-session", "security-system"}) {
        SCOPED_TRACE(hint);
        Inventory inventory;
        inventory.candidate("pkg;1;arch;", "normal");
        inventory.restart("pkg;1;arch;", hint);
        const auto result = inventory.finish(false);
        EXPECT_EQ(result.at("packages").at(0).at("restart"), hint);
    }
}

TEST(InventoryTest, RejectsMalformedIdsWithoutKeepingPartialRows) {
    Inventory inventory;
    const std::string too_long(513, 'x');
    const std::string invalid[] = {
        "", "pkg;1;arch", "pkg;1;;repo", ";1;arch;", "pkg;;arch;", "pkg;1;arch;repo;extra",
        "pkg;1;arch;https://user:secret@host", "pkg;1;arch;repo\n", "pkg;1;arch;a//b",
        "pkg/name;1;arch;", "pkg;1;arch;repo name", too_long + ";1;arch;",
        "pkg;" + too_long + ";arch;", "pkg;1;" + too_long + ";", "pkg;1;arch;" + too_long,
    };
    for (const auto& id : invalid) {
        SCOPED_TRACE(id);
        expect_failure("PACKAGE_INVALID", [&] { inventory.candidate(id, "normal"); });
    }
    EXPECT_TRUE(inventory.rows().empty());
}

TEST(InventoryTest, AcceptsVersionPunctuationEmptyRepositoriesAndMaximumFieldLengths) {
    Inventory inventory;
    inventory.candidate("libc++;1:3.0~rc1^1%2;i386;deb/main", "normal");
    inventory.candidate("pkg;1;arch;", "normal");
    const std::string field(512, 'x');
    inventory.candidate(field + ";" + field + ";" + field + ";" + field, "normal");
    EXPECT_EQ(inventory.rows().size(), 3u);
}

TEST(ValidationTest, PackageFieldsRespectLengthRepositoryAndCharacterRules) {
    EXPECT_TRUE(
        patchkit::valid_field("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._+:~^%-"));
    EXPECT_TRUE(patchkit::valid_field(std::string(512, 'x')));
    EXPECT_FALSE(patchkit::valid_field(std::string(513, 'x')));
    EXPECT_FALSE(patchkit::valid_field(""));
    EXPECT_TRUE(patchkit::valid_field("", true));
    EXPECT_TRUE(patchkit::valid_field("deb/main", true));
    EXPECT_FALSE(patchkit::valid_field("deb/main"));
    EXPECT_FALSE(patchkit::valid_field("a//b", true));
    EXPECT_FALSE(patchkit::valid_field("repo name", true));
    EXPECT_FALSE(patchkit::valid_field("repo\n", true));
    EXPECT_FALSE(patchkit::valid_field("repo\r", true));
    EXPECT_FALSE(patchkit::valid_field("repo;name"));
    EXPECT_FALSE(patchkit::valid_field("repo@name", true));
    EXPECT_FALSE(patchkit::valid_field("repo=name"));
    const auto max_repository = std::string(511, 'x') + "/";
    EXPECT_TRUE(patchkit::valid_field(max_repository, true));
    EXPECT_FALSE(patchkit::valid_field(max_repository + "x", true));
}

TEST(ValidationTest, AptPackageNamesUseLowercaseDebianBoundaries) {
    EXPECT_TRUE(patchkit::valid_package("ab"));
    EXPECT_TRUE(patchkit::valid_package("0z"));
    EXPECT_TRUE(patchkit::valid_package("libstdc++6"));
    EXPECT_TRUE(patchkit::valid_package("g++"));
    EXPECT_TRUE(patchkit::valid_package(std::string(255, 'a')));
    EXPECT_TRUE(patchkit::valid_package("a.b-" + std::string(251, '9')));
    EXPECT_FALSE(patchkit::valid_package(""));
    EXPECT_FALSE(patchkit::valid_package("a"));
    EXPECT_FALSE(patchkit::valid_package(std::string(256, 'a')));
    for (const auto* name : {"Apt", "curl=7", "curl-", "curl.", "+foo", ".foo", "foo bar", "foo_1",
                             "foo/oldstable", "foo:amd64", "f\xc3\xb6o"}) {
        SCOPED_TRACE(name);
        EXPECT_FALSE(patchkit::valid_package(name));
    }
}

TEST(ProtocolTest, EmptyScanSucceedsOnEachSupportedBackend) {
    for (const auto* backend : {"apt", "aptcc", "dnf", "dnf5"}) {
        SCOPED_TRACE(backend);
        const auto data = decode(frame("scan", backend, Inventory{}.finish(false)));
        EXPECT_EQ(data.at("action"), "scan");
        EXPECT_EQ(data.at("backend"), backend);
        EXPECT_EQ(data.at("status"), "ok");
        EXPECT_TRUE(data.at("error").is_null());
        EXPECT_EQ(data.at("counts").at("updates"), 0);
        EXPECT_EQ(data.at("packages"), json::array());
        EXPECT_EQ(data.at("truncated"), false);
    }
}

TEST(ProtocolTest, ErrorFramesCarryKnownCodesWithoutReportingZeroUpdates) {
    for (const auto* code : {"BUS_UNAVAILABLE", "SERVICE_UNAVAILABLE", "BACKEND_UNSUPPORTED",
                             "QUERY_UNSUPPORTED", "NOT_AUTHORIZED", "TRANSACTION_FAILED",
                             "PACKAGE_INVALID", "TIMEOUT", "INVALID_ACTION", "INTERNAL_ERROR"}) {
        SCOPED_TRACE(code);
        const auto data = decode(frame("scan", "dnf5", Failure(code)));
        EXPECT_EQ(data.at("status"), "error");
        EXPECT_EQ(data.at("backend"), "dnf5");
        EXPECT_EQ(data.at("error").at("code"), code);
        EXPECT_FALSE(data.at("error").at("message").get<std::string>().empty());
        EXPECT_FALSE(data.contains("counts"));
        EXPECT_FALSE(data.contains("packages"));
    }
}

TEST(ProtocolTest, ErrorCodeConstantsMatchStableWireCodes) {
    const std::pair<const char*, const char*> expected[] = {
        {patchkit::error_code::bus_unavailable, "BUS_UNAVAILABLE"},
        {patchkit::error_code::service_unavailable, "SERVICE_UNAVAILABLE"},
        {patchkit::error_code::backend_unsupported, "BACKEND_UNSUPPORTED"},
        {patchkit::error_code::query_unsupported, "QUERY_UNSUPPORTED"},
        {patchkit::error_code::not_authorized, "NOT_AUTHORIZED"},
        {patchkit::error_code::transaction_failed, "TRANSACTION_FAILED"},
        {patchkit::error_code::package_invalid, "PACKAGE_INVALID"},
        {patchkit::error_code::timeout, "TIMEOUT"},
        {patchkit::error_code::invalid_action, "INVALID_ACTION"},
        {patchkit::error_code::internal_error, "INTERNAL_ERROR"},
    };
    for (const auto& [constant, wire] : expected) {
        SCOPED_TRACE(wire);
        EXPECT_STREQ(constant, wire);
        EXPECT_EQ(decode(frame("scan", "apt", Failure(constant))).at("error").at("code"), wire);
    }
}

TEST(ProtocolTest, RedactsUnrecognizedActionBackendAndDiagnostic) {
    const Failure unsafe("secret diagnostic");
    EXPECT_STREQ(unsafe.what(), "INTERNAL_ERROR");
    const auto wire = frame("secret action", "secret backend", unsafe);
    EXPECT_EQ(wire.find("secret"), std::string::npos);
    const auto data = decode(wire);
    EXPECT_EQ(data.at("action"), "invalid");
    EXPECT_TRUE(data.at("backend").is_null());
    EXPECT_EQ(data.at("error").at("code"), "INTERNAL_ERROR");
}

TEST(ProtocolTest, RejectsInvalidSuccessEnvelopes) {
    expect_failure("INVALID_ACTION", [] { frame("install", "apt", json::object()); });
    expect_failure("BACKEND_UNSUPPORTED", [] { frame("scan", "unknown", json::object()); });
    expect_failure("INTERNAL_ERROR", [] { frame("doctor", "apt", json::array()); });
    expect_failure("INTERNAL_ERROR", [] { frame("scan", "apt", json{{"packages", nullptr}}); });
}

TEST(ProtocolTest, RejectsOversizedEnvelopesEvenWithoutPackageRows) {
    const std::string oversized(64 * 1024, 'x');
    const json scan = {{"packages", json::array()}, {"padding", oversized}};
    const json doctor = {{"packagekit_version", oversized}};
    expect_failure("INTERNAL_ERROR", [&] { frame("scan", "apt", scan, 64); });
    expect_failure("INTERNAL_ERROR", [&] { frame("doctor", "apt", doctor, 64); });
}

TEST(ProtocolTest, TruncationPreservesTotalsRebootEvidenceAndWholeRowsInOrder) {
    Inventory inventory;
    for (int i = 0; i < 2000; ++i) {
        inventory.candidate("test-" + std::to_string(i) + ";1:3.0~rc;i386;deb/main",
                            i % 2 == 0 ? "security" : "normal");
    }
    const auto scan = inventory.finish(true);
    const auto full = frame("scan", "apt", scan);
    const auto complete = decode(full);
    EXPECT_GT(full.size(), 64u * 1024);
    EXPECT_EQ(complete.at("truncated"), false);
    EXPECT_TRUE(complete.at("packages") == scan.at("packages"));

    const auto data = decode(frame("scan", "apt", scan, 64), 64);
    EXPECT_EQ(data.at("truncated"), true);
    EXPECT_EQ(data.at("reboot_required"), true);
    EXPECT_EQ(data.at("reboot_source"), "/run/reboot-required");
    EXPECT_EQ(data.at("counts"), (json{{"updates", 2000}, {"security_marked", 1000}, {"unclassified", 1000}}));
    const auto& visible = data.at("packages");
    const auto& all = scan.at("packages");
    ASSERT_FALSE(visible.empty());
    ASSERT_LT(visible.size(), all.size());
    EXPECT_TRUE(std::equal(visible.begin(), visible.end(), all.begin()));
}

TEST(ProtocolTest, RejectsOutOfRangeBudgetsBeforeMultiplyingBy1024) {
    const std::size_t limits[] = {0, 63, 8193, std::numeric_limits<std::size_t>::max()};
    for (const auto limit : limits) {
        SCOPED_TRACE(limit);
        expect_failure("INVALID_ACTION", [&] { frame("scan", "apt", Inventory{}.finish(false), limit); });
    }
}

TEST(ProtocolTest, OutputLimitConstantsKeepDocumentedRange) {
    EXPECT_EQ(patchkit::min_output_kib, 64u);
    EXPECT_EQ(patchkit::max_output_kib, 8192u);
    EXPECT_EQ(patchkit::default_output_kib, 4096u);
    EXPECT_FALSE(patchkit::valid_output_kib(patchkit::min_output_kib - 1));
    EXPECT_TRUE(patchkit::valid_output_kib(patchkit::min_output_kib));
    EXPECT_TRUE(patchkit::valid_output_kib(patchkit::max_output_kib));
    EXPECT_FALSE(patchkit::valid_output_kib(patchkit::max_output_kib + 1));
}

class OutputLimitTest : public testing::TestWithParam<std::size_t> {};

TEST_P(OutputLimitTest, AcceptsExactWireBudgetAndDropsEntireRowOneByteOver) {
    const auto limit_kib = GetParam();
    Inventory inventory;
    inventory.candidate("app;2;amd64;", "security");
    inventory.installed("app", "amd64", "1");
    auto scan = inventory.finish(false);
    auto& versions = scan.at("packages").at(0).at("installed");
    const auto encode = [&] {
        return limit_kib == 4096 ? frame("scan", "apt", scan) : frame("scan", "apt", scan, limit_kib);
    };
    // Each extra version adds two quotes and a comma. Leave space for the last one.
    auto remaining = limit_kib * 1024 - encode().size();
    while (remaining > 515) {
        const auto bytes = std::min<std::size_t>(515, remaining - 4);
        const auto number = std::to_string(versions.size());
        versions.push_back(number + std::string(bytes - 3 - number.size(), 'x'));
        remaining -= bytes;
    }
    versions.push_back(std::string(remaining - 3, 'v'));
    const auto exact = encode();
    ASSERT_EQ(exact.size(), limit_kib * 1024);
    EXPECT_EQ(decode(exact, limit_kib).at("truncated"), false);

    versions.at(0) = "11";
    const auto over = decode(encode(), limit_kib);
    EXPECT_EQ(over.at("truncated"), true);
    EXPECT_TRUE(over.at("packages").empty());
    EXPECT_EQ(over.at("counts").at("updates"), 1);

    // The first row fills the budget exactly. Subtracting a comma from a
    // zero-byte remainder must not wrap around and admit the next row.
    if (limit_kib == 64) {
        versions.at(0) = "1";
        scan.at("counts") = {{"updates", 2}, {"security_marked", 1}, {"unclassified", 1}};
        scan.at("packages").push_back({{"id", "other;2;amd64;"}, {"installed", json::array()},
                                       {"security", false}, {"restart", nullptr},
                                       {"evidence", "packagekit.info.normal"}});
        const auto partial = decode(encode(), limit_kib);
        EXPECT_EQ(partial.at("truncated"), true);
        EXPECT_EQ(partial.at("counts"), scan.at("counts"));
        ASSERT_EQ(partial.at("packages").size(), 1u);
        EXPECT_EQ(partial.at("packages").at(0).at("id"), "app;2;amd64;");
    }
}

INSTANTIATE_TEST_SUITE_P(KiB, OutputLimitTest, testing::Values(64u, 4096u, 8192u),
                         testing::PrintToStringParamName());
} // namespace
