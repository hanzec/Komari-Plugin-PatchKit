#include "cli.hpp"
#include "protocol.hpp"
#include "status.hpp"

#include <gtest/gtest.h>

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <stdexcept>
#include <string_view>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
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

    void launch(const char* mode, int expected, std::initializer_list<const char*> args) {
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
    }

    void invoke(const char* mode, int expected, std::initializer_list<const char*> args) {
        ASSERT_NO_FATAL_FAILURE(launch(mode, expected, args));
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

TEST_F(Cli, MaintenanceUsesFixedSudoArgumentsAndPrivateInput) {
    const auto verify = [&](const char* operation, const std::string& input) {
        EXPECT_TRUE(logs.empty());
        const auto actual = json::parse(output);
        EXPECT_EQ(actual.at("path"), "/usr/bin/sudo");
        EXPECT_EQ(actual.at("argv"), json::array({"/usr/bin/sudo", "-n", "-k", "-u", "root", "--",
                  "/opt/komari/patchkit/apt-maintenance", operation}));
        EXPECT_EQ(actual.at("env"), json::array({"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}));
        EXPECT_EQ(actual.at("stdin"), input);
    };
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"update"}));
    verify("update", "");
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"upgrade"}));
    verify("upgrade", "");
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"update", "libstdc++6"}));
    verify("upgrade-package", "libstdc++6\n");
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"update", "g++"}));
    verify("upgrade-package", "g++\n");
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"update", "0z"}));
    verify("upgrade-package", "0z\n");
    const std::string longest = "a.b-" + std::string(251, '9');
    ASSERT_NO_FATAL_FAILURE(launch("closed-input", 0, {"update", longest.c_str()}));
    verify("upgrade-package", longest + "\n");
    ASSERT_NO_FATAL_FAILURE(launch("remote", 0, {"update", longest.c_str()}));
    verify("upgrade-package", longest + "\n0123456789012345\n");
    ASSERT_NO_FATAL_FAILURE(launch("remote", 0, {"upgrade"}));
    verify("upgrade", "0123456789012345\n");
    ASSERT_NO_FATAL_FAILURE(launch("remote", 0, {"update"}));
    verify("update", "0123456789012345\n");
}

TEST_F(Cli, MaintenanceRejectsInvalidNamesOptionsAndExtraArguments) {
    const std::string too_long(256, 'a');
    for (auto name : {"", "a", "Apt", "curl=7", "foo:amd64", "foo/oldstable", "curl*", "c?rl",
                      "curl[1]", "curl-", "curl.", "+foo", ".foo", "--", "--help", "-v",
                      "foo bar", "foo\nbar", "private;id", "foo_1", "f\xc3\xb6o", too_long.c_str()}) {
        SCOPED_TRACE(name);
        ASSERT_NO_FATAL_FAILURE(launch("maintenance", 2, {"update", name}));
        EXPECT_TRUE(output.empty());
        EXPECT_NE(logs.find("Usage:"), std::string::npos);
    }
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 2, {"upgrade", "curl"}));
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 2, {"upgrade", "--version"}));
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 2, {"update", "curl", "openssl"}));
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 2, {"update", "--max-output-kib", "64"}));
    ASSERT_NO_FATAL_FAILURE(launch("bad-id", 2, {"update"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("PATCHKIT_TASK_ID"), std::string::npos);
    ASSERT_NO_FATAL_FAILURE(launch("bad-capture", 2, {"upgrade"}));
    EXPECT_TRUE(output.empty());
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 2, {"status", "--verbose"}));
    EXPECT_EQ(json::parse(output).at("error"), "INVALID_ACTION");
}

TEST_F(Cli, MaintenancePropagatesHelperFailureAndReportsLaunchErrors) {
    ASSERT_NO_FATAL_FAILURE(launch("helper-failed", 100, {"upgrade"}));
    EXPECT_EQ(output.find("PATCHKIT/"), std::string::npos);
    ASSERT_NO_FATAL_FAILURE(launch("exec-failed", 126, {"update"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("/usr/bin/sudo"), std::string::npos);
    ASSERT_NO_FATAL_FAILURE(launch("pipe-failed", 1, {"update", "curl"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("prepare input"), std::string::npos);
}

class Status : public testing::Test {
protected:
    char path[40] = "/tmp/patchkit-status-XXXXXX";
    const std::string id = "0123456789012345";
    const std::string uuid = "fd5cbcbc-eb74-4cba-8ab7-a861da4f1aec";
    const std::string head = id + " update - 100 0 1\n";
    const std::string tail = "110 finished 100 -\n";
    const json unavailable = {{"error", "STATUS_UNAVAILABLE"}};

    void SetUp() override {
        int fd = ::mkstemp(path);
        ASSERT_NE(fd, -1);
        ::close(fd);
    }
    void TearDown() override { ::unlink(path); }
    json read(const std::string& contents) {
        std::ofstream(path) << contents;
        return patchkit::maintenance_status(path, ::getuid());
    }
};

TEST_F(Status, ReadsAtomicSnapshotsWithNoRawDiagnostics) {
    const auto running = read(id + " upgrade-package libstdc++6 100 -1 " + std::to_string(::getpid()) +
                              "\n100 starting -1 -\n101 downloading 12 -\n105 installing 61 libstdc++6\n");
    EXPECT_EQ(running.at("task_id"), id);
    EXPECT_EQ(running.at("action"), "upgrade-package");
    EXPECT_EQ(running.at("package"), "libstdc++6");
    EXPECT_EQ(running.at("started_at"), 100);
    EXPECT_EQ(running.at("updated_at"), 105);
    EXPECT_EQ(running.at("status"), "running");
    EXPECT_EQ(running.at("stage"), "installing");
    EXPECT_EQ(running.at("progress"), 61);
    EXPECT_EQ(running.at("current_package"), "libstdc++6");
    EXPECT_TRUE(running.at("exit_code").is_null());
    EXPECT_EQ(running.at("events").size(), 3u);
    EXPECT_TRUE(running.at("events").front().at("progress").is_null());
    const auto done = read(uuid + " upgrade - 100 0 1\n109 configuring 99 g++\n" + tail);
    EXPECT_EQ(done.at("task_id"), uuid);
    EXPECT_EQ(done.at("status"), "success");
    EXPECT_EQ(done.at("exit_code"), 0);
    EXPECT_TRUE(done.at("package").is_null());
    EXPECT_TRUE(done.at("current_package").is_null());
    EXPECT_EQ(done.at("progress"), 100);
    const auto failed = read(id + " update - 100 100 1\n113 finished -1 -\n");
    EXPECT_EQ(failed.at("status"), "failed");
    EXPECT_EQ(failed.at("exit_code"), 100);
    EXPECT_TRUE(failed.at("progress").is_null());
}

TEST_F(Status, RejectsUntrustedFilesAndReportsIdleOnlyWhenAbsent) {
    EXPECT_EQ(read(""), unavailable);
    EXPECT_EQ(read(std::string(16385, 'a')), unavailable);
    ASSERT_EQ(::chmod(path, 0666), 0);
    EXPECT_EQ(read(head + tail), unavailable);
    ASSERT_EQ(::chmod(path, 0600), 0);
    EXPECT_EQ(patchkit::maintenance_status(path, ::getuid() + 1), unavailable);
    EXPECT_EQ(patchkit::maintenance_status("/tmp", ::getuid()), unavailable);
    ASSERT_EQ(::unlink(path), 0);
    EXPECT_EQ(patchkit::maintenance_status(path, ::getuid()), json({{"status", "idle"}}));
    ASSERT_EQ(::symlink("/dev/null", path), 0);
    EXPECT_EQ(patchkit::maintenance_status(path, ::getuid()), unavailable);
}

TEST_F(Status, RejectsInvalidOrInterruptedRecords) {
    for (const std::string invalid : {"private", "x update - 100 0 1", "0123456789012345 update - 100 0 1 extra",
                                      "222222222222222222222222222222222222 update - 100 0 1",
                                      "Fd5cbcbc-eb74-4cba-8ab7-a861da4f1aec update - 100 0 1"}) {
        EXPECT_EQ(read(invalid + "\n" + tail), unavailable);
    }
    for (const std::string invalid : {"unknown - 100 0 1", "upgrade-package - 100 0 1", "update pkg 100 0 1",
                                      "upgrade - 0 0 1", "update - 100 -2 1", "update - 100 256 1",
                                      "update - 100 0 0"}) {
        EXPECT_EQ(read(id + " " + invalid + "\n" + tail), unavailable);
    }
    EXPECT_EQ(read(id + " update - 100 -1 2147483647\n109 starting -1 -\n"), unavailable);
    for (const std::string invalid : {"", "private", "110 finished 100 -", "99 finished 0 -\n",
                                      "110 finished -2 -\n", "110 finished 101 -\n", "110 private 100 -\n",
                                      "110 finished 100 private:url\n", "110 installing 30 foo\n"}) {
        EXPECT_EQ(read(head + invalid), unavailable);
    }
    std::string events;
    for (int i = 0; i < 31; ++i) events += "109 installing 90 foo\n";
    EXPECT_EQ(read(head + events + tail).at("events").size(), 32u);
    EXPECT_EQ(read(head + events + "109 installing 95 foo\n" + tail), unavailable);
}
} // namespace

// The only real exec allowed here is GLib re-launching this test fixture.
// Intercept the production handoff even under root, without starting sudo.
extern "C" int __real_execve(const char*, char* const[], char* const[]);
extern "C" int __wrap_execve(const char* path, char* const argv[], char* const env[]) {
    if (executable && std::string_view(path) == executable) return __real_execve(path, argv, env);
    if (scenario == "exec-failed") {
        errno = ENOENT;
        return -1;
    }
    struct stat input{};
    if (fstat(STDIN_FILENO, &input) || !S_ISFIFO(input.st_mode)) std::_Exit(3);
    std::string line;
    for (int c; (c = std::getchar()) != EOF;) line += static_cast<char>(c);
    json actual = {{"path", path}, {"argv", json::array()}, {"env", json::array()}, {"stdin", line}};
    for (; *argv; ++argv) actual["argv"].push_back(*argv);
    for (; *env; ++env) actual["env"].push_back(*env);
    std::puts(actual.dump().c_str());
    std::exit(scenario == "helper-failed" ? 100 : 0);
}

int main(int argc, char** argv) {
    if (argc >= 4 && std::string_view(argv[1]) == "--fixture") {
        scenario = argv[2];
        g_unsetenv("PATCHKIT_MAX_OUTPUT_KIB");
        g_unsetenv("PATCHKIT_TASK_ID");
        if (scenario == "remote") g_setenv("PATCHKIT_TASK_ID", "0123456789012345", TRUE);
        if (scenario == "bad-id") g_setenv("PATCHKIT_TASK_ID", "01234567890\n2345", TRUE);
        if (scenario == "bad-capture") g_setenv("PATCHKIT_TASK_ID", "private", TRUE);
        if (scenario == "large") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "64", TRUE);
        if (scenario == "write-error" && !std::freopen("/dev/full", "w", stdout)) return 2;
        if (scenario == "maintenance") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "private", TRUE);
        if (scenario == "closed-input") ::close(STDIN_FILENO);
        if (scenario == "pipe-failed") {
            // Only one free descriptor, so opening a pair must fail.
            const rlimit limit{4, 4};
            if (setrlimit(RLIMIT_NOFILE, &limit) != 0) return 3;
        }
        patchkit::Deadlines deadlines;
        if (scenario == "cancel" || scenario == "cancel-error") deadlines = {10ms, 3s};
        if (scenario == "blocked") deadlines = {10ms, 50ms};
        return patchkit::run_cli(argc - 2, argv + 2, query, deadlines);
    }
    executable = argv[0];
    testing::InitGoogleTest(&argc, argv);
    return RUN_ALL_TESTS();
}
