#include "cli.hpp"
#include "protocol.hpp"

#include <gtest/gtest.h>

#include <cstdio>
#include <stdexcept>
#include <string_view>
#include <sys/wait.h>
#include <vector>

namespace {
using namespace std::chrono_literals;
using nlohmann::json;

const char* executable;
std::string_view scenario;

json query(const std::string& action, std::string& backend, GCancellable* cancel) {
    backend = "apt";
    // None of these diagnostics may enter the protocol line or the Agent log.
    g_print("private stdout");
    g_printerr("private stderr");
    g_message("private GLib message");
    if (scenario == "exception") throw std::runtime_error("private exception");
    if (scenario == "blocked") g_usleep(2 * G_USEC_PER_SEC);
    if (scenario == "cancel" || scenario == "cancel-error") {
        while (!g_cancellable_is_cancelled(cancel)) g_usleep(1000);
        if (scenario == "cancel-error") throw patchkit::Failure("TRANSACTION_FAILED");
    }
    if (action == "doctor") {
        return {{"packagekit_version", "1.2.8"},
                {"capabilities", {{"query", true}, {"detail", false}, {"refresh", "unknown"},
                                  {"simulate", "unknown"}, {"install", "unknown"}}}};
    }
    patchkit::Inventory inventory;
    const int count = scenario == "large" ? 1200 : 1;
    for (int i = 0; i < count; ++i)
        inventory.candidate("pkg-" + std::to_string(i) + ";2;amd64;updates", true);
    return inventory.finish(false);
}

// The CLI installs process-wide log handlers and the watchdog can terminate
// the process. Invoke it in a fresh child so those effects are tested too.
class Cli : public testing::Test {
protected:
    std::string output, logs;
    json data;

    void invoke(const char* mode, int expected, std::initializer_list<const char*> args) {
        std::vector<const char*> command{executable, "--fixture", mode};
        command.insert(command.end(), args);
        command.push_back(nullptr);
        g_autofree gchar* out = nullptr;
        g_autofree gchar* err = nullptr;
        g_autoptr(GError) error = nullptr;
        gint status = 0;
        ASSERT_TRUE(g_spawn_sync(nullptr, const_cast<gchar**>(command.data()), nullptr,
                                 G_SPAWN_DEFAULT, nullptr, nullptr, &out, &err, &status, &error))
            << (error ? error->message : "spawn failed");
        output = out;
        logs = err;
        ASSERT_TRUE(WIFEXITED(status)) << logs;
        ASSERT_EQ(WEXITSTATUS(status), expected) << logs;
        EXPECT_EQ(output.find("private"), std::string::npos);
        EXPECT_EQ(logs.find("private"), std::string::npos);
        if (std::string_view(mode) == "write-error") return;
        const std::string prefix = "PATCHKIT/2 ";
        ASSERT_EQ(output.substr(0, prefix.size()), prefix);
        ASSERT_EQ(output.find('\n'), output.size() - 1);
        data = json::parse(output.substr(prefix.size()));
        EXPECT_EQ(data.at("schema"), 2);
        EXPECT_EQ(data.at("action"), *args.begin());
        EXPECT_EQ(data.at("status"), expected ? "error" : "ok");
    }
};

TEST_F(Cli, DoctorSuccessKeepsDiagnosticsOffBothStreams) {
    ASSERT_NO_FATAL_FAILURE(invoke("success", 0, {"doctor"}));
    EXPECT_TRUE(logs.empty());
    EXPECT_EQ(data.at("packagekit_version"), "1.2.8");
    EXPECT_TRUE(data.at("error").is_null());
}

TEST_F(Cli, VerboseScanSeparatesProgressAndResult) {
    ASSERT_NO_FATAL_FAILURE(invoke("success", 0, {"scan", "--verbose"}));
    EXPECT_NE(logs.find("scan completed (apt)"), std::string::npos);
    EXPECT_EQ(data.at("counts").at("security_marked"), 1);
    EXPECT_EQ(data.at("packages").at(0).at("id"), "pkg-0;2;amd64;updates");
}

TEST_F(Cli, ExplicitLimitOverridesEnvironmentForTheActualResponse) {
    ASSERT_NO_FATAL_FAILURE(invoke("large", 0, {"scan"}));
    EXPECT_LE(output.size(), 64u * 1024);
    EXPECT_TRUE(data.at("truncated").get<bool>());
    EXPECT_EQ(data.at("counts").at("updates"), 1200);
    ASSERT_NO_FATAL_FAILURE(invoke("large", 0, {"scan", "--max-output-kib", "256"}));
    EXPECT_GT(output.size(), 64u * 1024);
    EXPECT_FALSE(data.at("truncated").get<bool>());
    EXPECT_EQ(data.at("packages").size(), 1200u);
}

TEST_F(Cli, UnexpectedExceptionsAreRedacted) {
    ASSERT_NO_FATAL_FAILURE(invoke("exception", 1, {"scan"}));
    EXPECT_EQ(data.at("error").at("code"), "INTERNAL_ERROR");
    EXPECT_TRUE(logs.empty());
    ASSERT_NO_FATAL_FAILURE(invoke("exception", 1, {"doctor", "--verbose"}));
    EXPECT_EQ(data.at("error").at("code"), "INTERNAL_ERROR");
    EXPECT_NE(logs.find("INTERNAL_ERROR"), std::string::npos);
}

TEST_F(Cli, CancellationOverridesBothLateSuccessAndTransactionFailure) {
    for (auto mode : {"cancel", "cancel-error"}) {
        SCOPED_TRACE(mode);
        ASSERT_NO_FATAL_FAILURE(invoke(mode, 1, {"scan"}));
        EXPECT_EQ(data.at("error").at("code"), "TIMEOUT");
        EXPECT_EQ(data.at("backend"), "apt");
        EXPECT_FALSE(data.contains("packages"));
    }
}

TEST_F(Cli, UnresponsiveBackendReceivesOneTimeoutFrameAndExits) {
    ASSERT_NO_FATAL_FAILURE(invoke("blocked", 1, {"doctor"}));
    EXPECT_EQ(data.at("error").at("code"), "TIMEOUT");
    EXPECT_TRUE(data.at("backend").is_null());
    EXPECT_TRUE(logs.empty());
}

TEST_F(Cli, OutputFailureDoesNotReportSuccess) {
    ASSERT_NO_FATAL_FAILURE(invoke("write-error", 1, {"scan"}));
    EXPECT_TRUE(output.empty());
}
} // namespace

int main(int argc, char** argv) {
    if (argc >= 4 && std::string_view(argv[1]) == "--fixture") {
        scenario = argv[2];
        g_unsetenv("PATCHKIT_MAX_OUTPUT_KIB");
        if (scenario == "large") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "64", TRUE);
        if (scenario == "write-error" && !std::freopen("/dev/full", "w", stdout)) return 2;
        patchkit::Deadlines deadlines;
        if (scenario == "cancel" || scenario == "cancel-error") deadlines = {10ms, 3s};
        if (scenario == "blocked") deadlines = {10ms, 50ms};
        return patchkit::run_cli(argc - 2, argv + 2, query, deadlines);
    }
    executable = argv[0];
    testing::InitGoogleTest(&argc, argv);
    return RUN_ALL_TESTS();
}
