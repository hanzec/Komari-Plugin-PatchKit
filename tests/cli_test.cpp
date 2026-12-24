#include "cli.hpp"
#include "deploy.hpp"
#include "protocol.hpp"
#include "status.hpp"

#include <gtest/gtest.h>
#include <glib.h>
#include <grp.h>
#include <pwd.h>

#include <algorithm>
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string_view>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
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
        inventory.candidate("pkg-" + std::to_string(i) + ";2;amd64;updates", "security");
    return inventory.finish(false);
}

// The CLI installs process-wide log handlers and the watchdog can terminate
// the process. Invoke it in a fresh child so those effects are tested too.
class Cli : public testing::Test {
protected:
    std::string output, logs;
    json data;

    void launch_command(const char* mode, int expected, const std::vector<const char*>& args) {
        std::vector<const char*> command{executable, "--fixture", mode};
        command.insert(command.end(), args.begin(), args.end());
        command.push_back(nullptr);
        g_autofree gchar* out = nullptr;
        g_autofree gchar* err = nullptr;
        g_autoptr(GError) error = nullptr;
        gint status = 0;
        g_auto(GStrv) env = nullptr;
        if (std::string_view(mode).rfind("unprivileged", 0) == 0) {
            // Under coverage builds the child drops to nobody before exit and
            // cannot write .gcda files into the root-owned build tree. Redirect
            // them to a writable directory so profiling diagnostics do not leak
            // into stderr and trip the no-log assertions.
            (void)::mkdir("/tmp/patchkit-gcov", 0777);
            (void)::chmod("/tmp/patchkit-gcov", 0777);
            gchar** base = g_get_environ();
            env = g_environ_setenv(base, "GCOV_PREFIX", "/tmp/patchkit-gcov", TRUE);
            env = g_environ_setenv(env, "GCOV_PREFIX_STRIP", "64", TRUE);
        }
        ASSERT_TRUE(g_spawn_sync(nullptr, const_cast<gchar**>(command.data()), env,
                                 G_SPAWN_DEFAULT, nullptr, nullptr, &out, &err, &status, &error))
            << (error ? error->message : "spawn failed");
        output = out;
        logs = err;
        ASSERT_TRUE(WIFEXITED(status)) << logs;
        ASSERT_EQ(WEXITSTATUS(status), expected) << logs;
        EXPECT_EQ(output.find("private"), std::string::npos);
        EXPECT_EQ(logs.find("private"), std::string::npos);
    }

    void launch(const char* mode, int expected, std::initializer_list<const char*> args) {
        launch_command(mode, expected, std::vector<const char*>(args.begin(), args.end()));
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

// Tests that install real root hooks in /opt/komari/patchkit, /etc/sudoers.d
// and exercise manager auto-detection. They run only as root in a disposable
// environment without an existing /opt/komari deployment.
class HooksFixture : public Cli {
protected:
    static constexpr uid_t nobody_uid = 65534;
    bool safe_ = false;
    bool created_apt_ = false;
    bool created_dnf_ = false;
    bool created_visudo_ = false;
    bool created_sbin_visudo_ = false;
    bool created_apt_alt_ = false;
    bool created_dnf_alt_ = false;
    bool sudoers_dir_pre_existed_ = false;
    std::vector<std::string> sudoers_before_;

    static bool exists(const std::string& path) {
        struct stat info {};
        return lstat(path.c_str(), &info) == 0;
    }

    static bool is_executable_file(const std::string& path) {
        struct stat info {};
        return stat(path.c_str(), &info) == 0 && S_ISREG(info.st_mode) && (info.st_mode & 0111) != 0 &&
               access(path.c_str(), X_OK) == 0;
    }

    static std::vector<std::string> entries(const std::string& directory) {
        std::vector<std::string> names;
        std::error_code error;
        for (const auto& entry : std::filesystem::directory_iterator(directory, error)) {
            names.push_back(entry.path().filename().string());
        }
        std::sort(names.begin(), names.end());
        return names;
    }

    static void write_file(const std::string& path, const std::string& content, mode_t mode, int owner = -1) {
        std::ofstream file(path, std::ios::binary);
        ASSERT_TRUE(file) << path;
        file << content;
        file.close();
        ASSERT_EQ(::chmod(path.c_str(), mode), 0) << path;
        if (owner >= 0) ASSERT_EQ(::chown(path.c_str(), static_cast<uid_t>(owner), static_cast<gid_t>(owner)), 0)
            << path;
    }

    static void expect_mode_owner(const std::string& path, mode_t mode, uid_t owner) {
        struct stat info {};
        ASSERT_EQ(lstat(path.c_str(), &info), 0) << path;
        EXPECT_EQ(info.st_mode & 07777, mode) << path;
        EXPECT_EQ(info.st_uid, owner) << path;
        EXPECT_EQ(info.st_gid, owner) << path;
    }

    static const struct passwd* nobody_account() {
        return getpwnam("nobody");
    }

    void ensure_manager(const std::string& manager) {
        if (manager == "apt") {
            if (is_executable_file("/usr/bin/apt-get") || is_executable_file("/usr/bin/apt")) return;
            ASSERT_FALSE(exists("/usr/bin/apt-get"));
            ASSERT_NO_FATAL_FAILURE(write_file("/usr/bin/apt-get", "#!/bin/sh\nexit 0\n", 0755, 0));
            created_apt_ = true;
        } else {
            if (is_executable_file("/usr/bin/dnf5") || is_executable_file("/usr/bin/dnf")) return;
            ASSERT_FALSE(exists("/usr/bin/dnf5"));
            ASSERT_NO_FATAL_FAILURE(write_file("/usr/bin/dnf5", "#!/bin/sh\nexit 0\n", 0755, 0));
            created_dnf_ = true;
        }
    }

    static bool has_manager(const std::string& manager) {
        if (manager == "apt")
            return is_executable_file("/usr/bin/apt-get") || is_executable_file("/usr/bin/apt");
        return is_executable_file("/usr/bin/dnf5") || is_executable_file("/usr/bin/dnf");
    }

    void ensure_sudoers_dir() {
        if (exists("/etc/sudoers.d")) return;
        ASSERT_EQ(::mkdir("/etc/sudoers.d", 0750), 0);
    }

    void ensure_visudo() {
        if (is_executable_file("/usr/sbin/visudo") || is_executable_file("/usr/bin/visudo")) return;
        ASSERT_NO_FATAL_FAILURE(write_file(
            "/usr/bin/visudo",
            "#!/bin/sh\n"
            "if [ -e /tmp/patchkit-visudo-signal ]; then kill -TERM $$; sleep 1; exit 1; fi\n"
            "if [ -e /tmp/patchkit-visudo-fail ]; then\n"
            "  printf 'fake visudo:\\trejected\\001\\177\\303\\266\\r\\n' >&2\n"
            "  i=0; while [ \"$i\" -lt 1500 ]; do printf x; i=$((i+1)); done\n"
            "  echo; exit 1\n"
            "fi\n"
            "[ \"$#\" -eq 2 ] && [ \"$1\" = -cf ] && [ -f \"$2\" ] || { echo 'fake visudo: bad arguments' >&2; exit 2; }\n"
            "grep -q 'ALL=(root) NOPASSWD: NOSETENV: /opt/komari/patchkit/' \"$2\" || { echo 'fake visudo: bad rule' >&2; exit 1; }\n"
            "exit 0\n",
            0755, 0));
        created_visudo_ = true;
    }

    void prepare_deploy() {
        ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
        ASSERT_NO_FATAL_FAILURE(ensure_manager("dnf"));
        ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
        ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    }

    void ensure_agent_binary(uid_t owner) {
        if (!exists("/opt/komari")) ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
        ASSERT_NO_FATAL_FAILURE(write_file("/opt/komari/patchkit-agent", "#!/bin/sh\necho test\n", 0755,
                                           static_cast<int>(owner)));
    }

    void expect_no_sudoers_temps() const {
        for (const auto& name : entries("/etc/sudoers.d")) {
            EXPECT_NE(name.rfind(".komari-patchkit-", 0), 0u) << name;
        }
    }

    void SetUp() override {
        if (geteuid() != 0) {
            GTEST_SKIP() << "requires root to install hooks in /opt/komari and /etc/sudoers.d";
            return;
        }
        struct stat info {};
        if (lstat("/opt/komari", &info) == 0) {
            GTEST_SKIP() << "/opt/komari already exists; refusing to modify an existing deployment";
            return;
        }
        sudoers_dir_pre_existed_ = exists("/etc/sudoers.d");
        sudoers_before_ = entries("/etc/sudoers.d");
        safe_ = true;
    }

    void TearDown() override {
        if (!safe_) return;
        std::error_code error;
        std::filesystem::remove_all("/opt/komari", error);
        if (created_apt_) ::unlink("/usr/bin/apt-get");
        if (created_dnf_) ::unlink("/usr/bin/dnf5");
        if (created_visudo_) ::unlink("/usr/bin/visudo");
        if (created_sbin_visudo_) ::unlink("/usr/sbin/visudo");
        if (created_apt_alt_) ::unlink("/usr/bin/apt");
        if (created_dnf_alt_) ::unlink("/usr/bin/dnf");
        ::unlink("/tmp/patchkit-visudo-fail");
        ::unlink("/tmp/patchkit-visudo-signal");
        if (!sudoers_dir_pre_existed_) {
            std::filesystem::remove_all("/etc/sudoers.d", error);
        } else {
            for (const auto& name : entries("/etc/sudoers.d")) {
                if (std::find(sudoers_before_.begin(), sudoers_before_.end(), name) == sudoers_before_.end()) {
                    std::filesystem::remove_all("/etc/sudoers.d/" + name, error);
                }
            }
        }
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

TEST_F(Cli, AcceptsOutputLimitBoundaries) {
    for (const auto* limit : {"64", "8192"}) {
        SCOPED_TRACE(limit);
        ASSERT_NO_FATAL_FAILURE(invoke("success", EXIT_SUCCESS, {"scan", "--max-output-kib", limit}));
        EXPECT_EQ(data.at("status"), "ok");
        EXPECT_EQ(data.at("truncated"), false);
    }
}

TEST_F(Cli, InvalidQueryArgumentsProduceSingleRedactedFrame) {
    const auto verify = [&](std::initializer_list<const char*> args) {
        ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, args));
        EXPECT_TRUE(logs.empty());
        const std::string prefix = "PATCHKIT/2 ";
        ASSERT_EQ(output.substr(0, prefix.size()), prefix);
        ASSERT_EQ(output.find('\n'), output.size() - 1);
        const auto data = json::parse(output.substr(prefix.size()));
        EXPECT_EQ(data.at("schema"), 2);
        EXPECT_EQ(data.at("action"), "invalid");
        EXPECT_TRUE(data.at("backend").is_null());
        EXPECT_EQ(data.at("status"), "error");
        EXPECT_EQ(data.at("error").at("code"), "INVALID_ACTION");
        EXPECT_FALSE(data.at("error").at("message").get<std::string>().empty());
    };
    verify({});
    verify({"install"});
    verify({"verify"});
    verify({"scan", "extra"});
    verify({"scan", "--private-token"});
    verify({"scan", "--max-output-kib"});
    verify({"--max-output-kib", "64"});
    for (const auto* limit : {"0", "63", "8193", "-1", "64.0", "1e3", "0x80", "128KiB",
                              "18446744073709551616000", "private", ""}) {
        SCOPED_TRACE(limit);
        verify({"scan", "--max-output-kib", limit});
    }
}

TEST_F(Cli, InvalidEnvironmentLimitIsRejectedUnlessExplicitlyOverridden) {
    const auto parse = [&]() -> json {
        const std::string prefix = "PATCHKIT/2 ";
        EXPECT_EQ(output.substr(0, prefix.size()), prefix);
        EXPECT_EQ(output.find('\n'), output.size() - 1);
        return json::parse(output.substr(prefix.size()));
    };
    for (const auto* mode : {"bad-env", "empty-env", "low-env", "high-env"}) {
        SCOPED_TRACE(mode);
        ASSERT_NO_FATAL_FAILURE(launch(mode, EXIT_FAILURE, {"scan"}));
        EXPECT_TRUE(logs.empty());
        const auto data = parse();
        EXPECT_EQ(data.at("action"), "invalid");
        EXPECT_TRUE(data.at("backend").is_null());
        EXPECT_EQ(data.at("error").at("code"), "INVALID_ACTION");
    }
    ASSERT_NO_FATAL_FAILURE(launch("bad-env", EXIT_SUCCESS, {"scan", "--max-output-kib", "4096"}));
    EXPECT_TRUE(logs.empty());
    const auto data = parse();
    EXPECT_EQ(data.at("action"), "scan");
    EXPECT_EQ(data.at("status"), "ok");
    EXPECT_TRUE(data.at("error").is_null());
}

TEST_F(Cli, HelpAndVersionExitCleanlyWithoutProtocolFrame) {
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"--version"}));
    EXPECT_NE(output.find(PATCHKIT_VERSION), std::string::npos);
    EXPECT_EQ(output.find("PATCHKIT/2 "), std::string::npos);
    EXPECT_TRUE(logs.empty());
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"--help"}));
    EXPECT_NE(output.find("patchkit status"), std::string::npos);
    EXPECT_NE(output.find("patchkit update <package>"), std::string::npos);
    EXPECT_NE(output.find("APT/DNF"), std::string::npos);
    EXPECT_EQ(output.find("PATCHKIT/2 "), std::string::npos);
    EXPECT_TRUE(logs.empty());
}

TEST_F(Cli, VersionSubcommandMatchesVersionFlag) {
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"version"}));
    EXPECT_EQ(output, std::string(PATCHKIT_VERSION) + "\n");
    EXPECT_TRUE(logs.empty());
}

TEST(DeployHelpers, AccountNamesAndSanitizedDiagnostics) {
    EXPECT_TRUE(patchkit::valid_account_name("nobody"));
    EXPECT_TRUE(patchkit::valid_account_name("A_b-c.9"));
    EXPECT_FALSE(patchkit::valid_account_name(nullptr));
    EXPECT_FALSE(patchkit::valid_account_name(""));
    EXPECT_FALSE(patchkit::valid_account_name("-root"));
    EXPECT_FALSE(patchkit::valid_account_name("a b"));
    EXPECT_FALSE(patchkit::valid_account_name("a:b"));
    const std::string too_long(65, 'a');
    EXPECT_FALSE(patchkit::valid_account_name(too_long.c_str()));

    EXPECT_EQ(patchkit::sanitize_text("a\tb\r\nc\x01\x7f\xc3\xb6  "), "a b  c");
    EXPECT_EQ(patchkit::sanitize_text("abc", 2), "ab");
    EXPECT_EQ(patchkit::sanitize_text("a   "), "a");
    EXPECT_EQ(patchkit::sanitize_text("   "), "");
    const std::string long_text(300, 'x');
    EXPECT_EQ(patchkit::sanitize_text(long_text).size(), 240u);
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

TEST_F(HooksFixture, DeployRejectsNonRootCallers) {
    ASSERT_NO_FATAL_FAILURE(launch_command("unprivileged", EXIT_FAILURE, {"deploy"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("root"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/opt/komari"));
}

TEST_F(HooksFixture, DeployUidZeroNeedsNoHooks) {
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy", "--uid", "0"}));
    EXPECT_NE(output.find("no maintenance hooks needed"), std::string::npos) << output;
    EXPECT_TRUE(logs.empty());
    EXPECT_FALSE(exists("/opt/komari"));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy", "--uid=0"}));
    EXPECT_NE(output.find("no maintenance hooks needed"), std::string::npos) << output;
    EXPECT_FALSE(exists("/opt/komari"));

    ASSERT_NO_FATAL_FAILURE(ensure_agent_binary(0));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy"}));
    EXPECT_NE(output.find("no maintenance hooks needed"), std::string::npos) << output;
    EXPECT_FALSE(exists("/opt/komari/patchkit"));
}

TEST_F(HooksFixture, DeployRejectsInvalidArgumentsAndUnknownUid) {
    for (const auto& args : std::vector<std::vector<const char*>>{
             {"deploy", "--uid"}, {"deploy", "--uid", "abc"}, {"deploy", "--uid", "1", "--uid", "2"},
             {"deploy", "--uid="}, {"deploy", "--uid=abc"}, {"deploy", "--uid", "4294967296"},
             {"deploy", "--unknown"}, {"deploy", "yum"}, {"deploy", "--uid", "4294967294"},
             {"deploy", "--uid", "4294967295"}}) {
        SCOPED_TRACE(args.size() > 2 ? args[2] : "deploy");
        ASSERT_NO_FATAL_FAILURE(launch_command("success", EXIT_FAILURE, args));
        EXPECT_TRUE(output.empty());
        EXPECT_FALSE(logs.empty());
        EXPECT_FALSE(exists("/opt/komari"));
    }
    const std::string weird = "\t\x01\x7f\r\n\xc3\xb6" + std::string(120, 'x') + "  ";
    ASSERT_NO_FATAL_FAILURE(launch_command("success", EXIT_FAILURE, {"deploy", weird.c_str()}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("unknown deploy argument"), std::string::npos) << logs;
    EXPECT_EQ(logs.find('\x01'), std::string::npos);
    EXPECT_EQ(logs.find('\x7f'), std::string::npos);
    EXPECT_FALSE(exists("/opt/komari"));
}

TEST_F(HooksFixture, DeployRequiresAgentBinaryWhenUidOmitted) {
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("patchkit-agent"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/opt/komari"));
}

TEST_F(HooksFixture, DeployAutoDetectsAgentUidAndInstallsAptAndDnfHooks) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string user = account->pw_name;
    ASSERT_NO_FATAL_FAILURE(prepare_deploy());
    ASSERT_NO_FATAL_FAILURE(ensure_agent_binary(account->pw_uid));

    const std::string legacy = "/etc/sudoers.d/komari-patchkit-" + user + "-update";
    const std::string unrelated = "/etc/sudoers.d/zzz-unrelated-patchkit-test";
    const std::string legacy_content = user + " ALL=(root) NOPASSWD: /opt/komari/patchkit/apt-maintenance update\n";
    ASSERT_NO_FATAL_FAILURE(write_file(legacy, legacy_content, 0440, 0));
    ASSERT_NO_FATAL_FAILURE(write_file(unrelated, "# keep this file\n", 0440, 0));

    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy"}));
    EXPECT_TRUE(logs.empty()) << logs;
    EXPECT_NE(output.find("installed apt maintenance hook: /opt/komari/patchkit/apt-maintenance"), std::string::npos)
        << output;
    EXPECT_NE(output.find("installed dnf maintenance hook: /opt/komari/patchkit/dnf-maintenance"), std::string::npos)
        << output;
    EXPECT_NE(output.find("/etc/sudoers.d/komari-patchkit-" + user + "-apt"), std::string::npos) << output;
    EXPECT_NE(output.find("/etc/sudoers.d/komari-patchkit-" + user + "-dnf"), std::string::npos) << output;

    expect_mode_owner("/opt/komari/patchkit", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/run", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/dnf-maintenance", 0755, 0);
    expect_mode_owner("/etc/sudoers.d/komari-patchkit-" + user + "-apt", 0440, 0);
    expect_mode_owner("/etc/sudoers.d/komari-patchkit-" + user + "-dnf", 0440, 0);

    const auto read_file = [](const std::string& path) {
        std::ifstream file(path, std::ios::binary);
        return std::string(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
    };
    const std::string apt_hook = read_file("/opt/komari/patchkit/apt-maintenance");
    const std::string dnf_hook = read_file("/opt/komari/patchkit/dnf-maintenance");
    EXPECT_EQ(apt_hook.rfind("#!/bin/sh\n", 0), 0u);
    EXPECT_EQ(dnf_hook.rfind("#!/bin/sh\n", 0), 0u);
    EXPECT_NE(apt_hook.find("kit_valid_package"), std::string::npos);
    EXPECT_NE(dnf_hook.find("kit_valid_package"), std::string::npos);
    EXPECT_EQ(apt_hook.find("dirname \"$0\"/lib"), std::string::npos);
    EXPECT_EQ(dnf_hook.find("dirname \"$0\"/lib"), std::string::npos);
    EXPECT_NE(apt_hook.find("apt-get"), std::string::npos);
    EXPECT_NE(dnf_hook.find("makecache"), std::string::npos);
    EXPECT_EQ(apt_hook.find("SETUP_REQUIRED"), std::string::npos);

    const auto expected_rules = [&](const std::string& manager) {
        const std::string helper = "/opt/komari/patchkit/" + manager + "-maintenance";
        return user + " ALL=(root) NOPASSWD: NOSETENV: " + helper + " update\n" + user +
               " ALL=(root) NOPASSWD: NOSETENV: " + helper + " upgrade\n" + user +
               " ALL=(root) NOPASSWD: NOSETENV: " + helper + " upgrade-package\n";
    };
    EXPECT_EQ(read_file("/etc/sudoers.d/komari-patchkit-" + user + "-apt"), expected_rules("apt"));
    EXPECT_EQ(read_file("/etc/sudoers.d/komari-patchkit-" + user + "-dnf"), expected_rules("dnf"));
    EXPECT_EQ(read_file(legacy), legacy_content);
    EXPECT_EQ(read_file(unrelated), "# keep this file\n");
    expect_no_sudoers_temps();
}

TEST_F(HooksFixture, DeployHonorsUidOverrideAndExplicitManagers) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string user = account->pw_name;
    const std::string uid_text = std::to_string(account->pw_uid);
    const std::string uid_option = "--uid=" + uid_text;
    ASSERT_NO_FATAL_FAILURE(prepare_deploy());

    ASSERT_NO_FATAL_FAILURE(
        launch("success", EXIT_SUCCESS, {"deploy", uid_option.c_str(), "apt"}));
    EXPECT_NE(output.find("installed apt maintenance hook"), std::string::npos) << output;
    EXPECT_EQ(output.find("dnf maintenance hook"), std::string::npos) << output;
    EXPECT_TRUE(exists("/opt/komari/patchkit/apt-maintenance"));
    EXPECT_FALSE(exists("/opt/komari/patchkit/dnf-maintenance"));
    EXPECT_TRUE(exists("/etc/sudoers.d/komari-patchkit-" + user + "-apt"));
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + user + "-dnf"));

    ASSERT_NO_FATAL_FAILURE(
        launch("success", EXIT_SUCCESS, {"deploy", "dnf5", "--uid", uid_text.c_str()}));
    EXPECT_NE(output.find("installed dnf maintenance hook"), std::string::npos) << output;
    EXPECT_TRUE(exists("/opt/komari/patchkit/apt-maintenance"));
    EXPECT_TRUE(exists("/opt/komari/patchkit/dnf-maintenance"));
    EXPECT_TRUE(exists("/etc/sudoers.d/komari-patchkit-" + user + "-apt"));
    EXPECT_TRUE(exists("/etc/sudoers.d/komari-patchkit-" + user + "-dnf"));
}

TEST_F(HooksFixture, DeployRepairsHookDirectoriesWithoutTouchingFiles) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string user = account->pw_name;
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());

    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::mkdir("/opt/komari/patchkit", 0700), 0);
    ASSERT_EQ(::chown("/opt/komari/patchkit", account->pw_uid, account->pw_gid), 0);
    ASSERT_EQ(::mkdir("/opt/komari/patchkit/run", 0700), 0);
    ASSERT_EQ(::chown("/opt/komari/patchkit/run", account->pw_uid, account->pw_gid), 0);
    const std::string old_file = "/opt/komari/patchkit/patchkit";
    ASSERT_NO_FATAL_FAILURE(write_file(old_file, "old worker bytes\n", 0644, static_cast<int>(account->pw_uid)));
    const std::string legacy = "/etc/sudoers.d/komari-patchkit-" + user + "-update";
    ASSERT_NO_FATAL_FAILURE(write_file(legacy, "# legacy rule\n", 0440, 0));

    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy", "--uid", std::to_string(account->pw_uid).c_str()}));
    EXPECT_TRUE(logs.empty()) << logs;
    expect_mode_owner("/opt/komari/patchkit", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/run", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
    struct stat info {};
    ASSERT_EQ(lstat(old_file.c_str(), &info), 0);
    EXPECT_EQ(info.st_uid, account->pw_uid) << "unrelated files must not be chowned recursively";
    EXPECT_EQ(info.st_mode & 07777, 0644);
    std::ifstream old_worker(old_file);
    std::string bytes((std::istreambuf_iterator<char>(old_worker)), std::istreambuf_iterator<char>());
    EXPECT_EQ(bytes, "old worker bytes\n");
    EXPECT_TRUE(exists(legacy));
}

TEST_F(HooksFixture, DeployAcceptsAgentOwnedKomariParentWithoutChangingIt) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::chown("/opt/komari", account->pw_uid, account->pw_gid), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS,
                                   {"deploy", "--uid", std::to_string(account->pw_uid).c_str(), "apt"}));
    EXPECT_TRUE(logs.empty()) << logs;
    expect_mode_owner("/opt/komari", 0755, account->pw_uid);
    expect_mode_owner("/opt/komari/patchkit", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/run", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
    EXPECT_TRUE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-apt"));
}

TEST_F(HooksFixture, DeployRejectsSymlinkAndNonDirectoryBase) {
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::symlink("/tmp", "/opt/komari/patchkit"), 0);
    const std::string uid = std::to_string(nobody_uid);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("symlink not allowed: /opt/komari/patchkit"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-nobody-apt"));
    ASSERT_EQ(::unlink("/opt/komari/patchkit"), 0);

    ASSERT_NO_FATAL_FAILURE(write_file("/opt/komari/patchkit", "not a directory\n", 0644, 0));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("not a directory: /opt/komari/patchkit"), std::string::npos) << logs;
    ASSERT_EQ(::unlink("/opt/komari/patchkit"), 0);

    ASSERT_EQ(::mkdir("/opt/komari/patchkit", 0755), 0);
    ASSERT_EQ(::symlink("/tmp", "/opt/komari/patchkit/run"), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("symlink not allowed: /opt/komari/patchkit/run"), std::string::npos) << logs;
    ASSERT_EQ(::unlink("/opt/komari/patchkit/run"), 0);
    ASSERT_EQ(::rmdir("/opt/komari/patchkit"), 0);
}

TEST_F(HooksFixture, DeployRejectsUnsafeKomariParent) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string uid = std::to_string(account->pw_uid);
    ASSERT_NO_FATAL_FAILURE(prepare_deploy());

    ASSERT_EQ(::symlink("/tmp", "/opt/komari"), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("symlink not allowed: /opt/komari"), std::string::npos) << logs;
    ASSERT_EQ(::unlink("/opt/komari"), 0);

    ASSERT_NO_FATAL_FAILURE(write_file("/opt/komari", "not a directory\n", 0644, 0));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_NE(logs.find("not a directory: /opt/komari"), std::string::npos) << logs;
    ASSERT_EQ(::unlink("/opt/komari"), 0);

    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::chown("/opt/komari", 12345, 12345), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_NE(logs.find("not owned by root or the Agent account: /opt/komari"), std::string::npos) << logs;
    ASSERT_EQ(::chmod("/opt/komari", 0775), 0);
    ASSERT_EQ(::chown("/opt/komari", 0, 0), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_NE(logs.find("group or other writable: /opt/komari"), std::string::npos) << logs;
    ASSERT_EQ(::rmdir("/opt/komari"), 0);
    EXPECT_FALSE(exists("/opt/komari/patchkit"));
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-apt"));
}

TEST_F(HooksFixture, DeployRejectsUnsafeSudoersDirectory) {
    if (exists("/etc/sudoers.d")) GTEST_SKIP() << "/etc/sudoers.d already exists on this host";
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string uid = std::to_string(account->pw_uid);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    const auto check_error = [&](const char* expected) {
        ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
        EXPECT_TRUE(output.empty());
        EXPECT_NE(logs.find(expected), std::string::npos) << logs;
        EXPECT_FALSE(exists("/opt/komari"));
    };

    ASSERT_EQ(::symlink("/tmp", "/etc/sudoers.d"), 0);
    check_error("symlink not allowed: /etc/sudoers.d");
    ASSERT_EQ(::unlink("/etc/sudoers.d"), 0);

    ASSERT_NO_FATAL_FAILURE(write_file("/etc/sudoers.d", "not a directory\n", 0644, 0));
    check_error("not a directory: /etc/sudoers.d");
    ASSERT_EQ(::unlink("/etc/sudoers.d"), 0);

    ASSERT_EQ(::mkdir("/etc/sudoers.d", 0755), 0);
    ASSERT_EQ(::chown("/etc/sudoers.d", account->pw_uid, account->pw_gid), 0);
    check_error("/etc/sudoers.d is not owned by root");
    ASSERT_EQ(::chown("/etc/sudoers.d", 0, 0), 0);
    ASSERT_EQ(::chmod("/etc/sudoers.d", 0777), 0);
    check_error("/etc/sudoers.d is group or other writable");
    ASSERT_EQ(::rmdir("/etc/sudoers.d"), 0);
}

TEST_F(HooksFixture, DeployInstallFailuresCleanTemporaryFiles) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string user = account->pw_name;
    const std::string uid = std::to_string(account->pw_uid);
    const std::string base = "/opt/komari/patchkit";
    ASSERT_NO_FATAL_FAILURE(prepare_deploy());
    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::mkdir(base.c_str(), 0755), 0);
    ASSERT_EQ(::mkdir((base + "/apt-maintenance").c_str(), 0755), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("cannot install /opt/komari/patchkit/apt-maintenance"), std::string::npos) << logs;
    EXPECT_EQ(entries(base), (std::vector<std::string>{"apt-maintenance", "run"}));
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + user + "-apt"));
    ASSERT_EQ(::rmdir((base + "/apt-maintenance").c_str()), 0);

    const std::string sudoers_target = "/etc/sudoers.d/komari-patchkit-" + user + "-apt";
    ASSERT_EQ(::mkdir(sudoers_target.c_str(), 0755), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("cannot install " + sudoers_target), std::string::npos) << logs;
    expect_no_sudoers_temps();
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
    ASSERT_EQ(::rmdir(sudoers_target.c_str()), 0);
}

TEST_F(HooksFixture, DeployReportsMissingManagers) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string uid = std::to_string(account->pw_uid);
    if (!has_manager("apt") && !has_manager("dnf")) {
        ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str()}));
        EXPECT_TRUE(output.empty());
        EXPECT_NE(logs.find("no supported package manager"), std::string::npos) << logs;
        EXPECT_FALSE(exists("/opt/komari"));
    }
}

TEST_F(HooksFixture, DeployExplicitManagersDoNotRequireInstalledTools) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS,
                                   {"deploy", "--uid", std::to_string(account->pw_uid).c_str(), "apt", "dnf"}));
    EXPECT_TRUE(logs.empty()) << logs;
    EXPECT_TRUE(exists("/opt/komari/patchkit/apt-maintenance"));
    EXPECT_TRUE(exists("/opt/komari/patchkit/dnf-maintenance"));
    EXPECT_TRUE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-apt"));
    EXPECT_TRUE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-dnf"));
}

TEST_F(HooksFixture, DeployRejectsMissingVisudo) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string uid = std::to_string(account->pw_uid);
    if (!is_executable_file("/usr/sbin/visudo") && !is_executable_file("/usr/bin/visudo")) {
        ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
        ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
        ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
        EXPECT_TRUE(output.empty());
        EXPECT_NE(logs.find("visudo is not available"), std::string::npos) << logs;
        EXPECT_FALSE(exists("/opt/komari/patchkit"));
    }
}

TEST_F(HooksFixture, DeployRejectsMissingSudoersDirectory) {
    if (exists("/etc/sudoers.d")) GTEST_SKIP() << "/etc/sudoers.d already exists on this host";
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE,
                                   {"deploy", "--uid", std::to_string(account->pw_uid).c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("/etc/sudoers.d"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/opt/komari/patchkit"));
}

TEST_F(HooksFixture, DeployVisudoFailureCleansTemporarySudoers) {
    if (is_executable_file("/usr/sbin/visudo") || is_executable_file("/usr/bin/visudo")) {
        GTEST_SKIP() << "the fake visudo failure marker is only used when visudo is absent";
    }
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    ASSERT_NO_FATAL_FAILURE(write_file("/tmp/patchkit-visudo-fail", "fail\n", 0600, 0));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE,
                                   {"deploy", "--uid", std::to_string(account->pw_uid).c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("visudo rejected sudoers for apt"), std::string::npos) << logs;
    EXPECT_EQ(logs.find('\x01'), std::string::npos);
    EXPECT_EQ(logs.find('\x7f'), std::string::npos);
    EXPECT_LT(logs.size(), 600u);
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-apt"));
    expect_no_sudoers_temps();
    ASSERT_EQ(::unlink("/tmp/patchkit-visudo-fail"), 0);

    ASSERT_NO_FATAL_FAILURE(write_file("/tmp/patchkit-visudo-signal", "signal\n", 0600, 0));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE,
                                   {"deploy", "--uid", std::to_string(account->pw_uid).c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("visudo rejected sudoers for apt"), std::string::npos) << logs;
    EXPECT_NE(logs.find("(exit -1)"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-apt"));
    expect_no_sudoers_temps();
    ASSERT_EQ(::unlink("/tmp/patchkit-visudo-signal"), 0);
}

TEST_F(HooksFixture, DeployReportsVisudoExecFailure) {
    if (is_executable_file("/usr/sbin/visudo") || is_executable_file("/usr/bin/visudo")) {
        GTEST_SKIP() << "requires an environment without visudo";
    }
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(write_file("/usr/sbin/visudo", "#!/nonexistent/interpreter\nexit 0\n", 0755, 0));
    created_sbin_visudo_ = true;
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE,
                                   {"deploy", "--uid", std::to_string(account->pw_uid).c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("visudo rejected sudoers for apt"), std::string::npos) << logs;
    EXPECT_NE(logs.find("cannot execute visudo"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + std::string(account->pw_name) + "-apt"));
    expect_no_sudoers_temps();
}

TEST_F(HooksFixture, DeployReportsTemporaryFileWriteFailure) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string user = account->pw_name;
    const std::string uid = std::to_string(account->pw_uid);
    ASSERT_NO_FATAL_FAILURE(prepare_deploy());

    ASSERT_NO_FATAL_FAILURE(launch("deploy-fsize-limit", EXIT_FAILURE, {"deploy", "--uid", uid.c_str(), "apt"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("cannot write temporary file"), std::string::npos) << logs;
    EXPECT_FALSE(exists("/opt/komari/patchkit/apt-maintenance"));
    EXPECT_FALSE(exists("/etc/sudoers.d/komari-patchkit-" + user + "-apt"));
    EXPECT_EQ(entries("/opt/komari/patchkit"), (std::vector<std::string>{"run"}));
}

TEST_F(HooksFixture, DeployDetectsAlternativeManagerPaths) {
    if (is_executable_file("/usr/bin/apt-get") || is_executable_file("/usr/bin/apt") ||
        is_executable_file("/usr/bin/dnf5") || is_executable_file("/usr/bin/dnf")) {
        GTEST_SKIP() << "requires an environment without package manager tools";
    }
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    const std::string uid = std::to_string(account->pw_uid);
    ASSERT_NO_FATAL_FAILURE(ensure_sudoers_dir());
    ASSERT_NO_FATAL_FAILURE(ensure_visudo());
    ASSERT_NO_FATAL_FAILURE(write_file("/usr/bin/apt", "#!/bin/sh\nexit 0\n", 0755, 0));
    created_apt_alt_ = true;
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy", "--uid", uid.c_str()}));
    EXPECT_TRUE(logs.empty()) << logs;
    EXPECT_NE(output.find("installed apt maintenance hook"), std::string::npos) << output;
    EXPECT_EQ(output.find("dnf maintenance hook"), std::string::npos) << output;
    EXPECT_TRUE(exists("/opt/komari/patchkit/apt-maintenance"));
    EXPECT_FALSE(exists("/opt/komari/patchkit/dnf-maintenance"));
    ASSERT_EQ(::unlink("/usr/bin/apt"), 0);
    created_apt_alt_ = false;

    ASSERT_NO_FATAL_FAILURE(write_file("/usr/bin/dnf", "#!/bin/sh\nexit 0\n", 0755, 0));
    created_dnf_alt_ = true;
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"deploy", "--uid", uid.c_str()}));
    EXPECT_TRUE(logs.empty()) << logs;
    EXPECT_NE(output.find("installed dnf maintenance hook"), std::string::npos) << output;
    EXPECT_TRUE(exists("/opt/komari/patchkit/dnf-maintenance"));
    ASSERT_EQ(::unlink("/usr/bin/dnf"), 0);
    created_dnf_alt_ = false;
}

TEST_F(HooksFixture, StatusSubcommandReadsFixedRunStatus) {
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"status"}));
    EXPECT_EQ(output, "{\"status\":\"idle\"}\n");
    EXPECT_TRUE(logs.empty());

    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::mkdir("/opt/komari/patchkit", 0755), 0);
    ASSERT_EQ(::mkdir("/opt/komari/patchkit/run", 0755), 0);
    const std::string status_path = "/opt/komari/patchkit/run/status";
    const std::string record =
        "0123456789012345 update - 100 -1 " + std::to_string(::getpid()) +
        "\n100 starting -1 -\n101 downloading 12 -\n";
    ASSERT_NO_FATAL_FAILURE(write_file(status_path, record, 0644, 0));
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"status"}));
    EXPECT_TRUE(logs.empty());
    const auto data = json::parse(output);
    EXPECT_EQ(data.at("task_id"), "0123456789012345");
    EXPECT_EQ(data.at("action"), "update");
    EXPECT_EQ(data.at("status"), "running");
    EXPECT_EQ(data.at("stage"), "downloading");

    ASSERT_EQ(::chmod(status_path.c_str(), 0666), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_FAILURE, {"status"}));
    EXPECT_EQ(output, "{\"error\":\"STATUS_UNAVAILABLE\"}\n");
    ASSERT_EQ(::unlink(status_path.c_str()), 0);
    ASSERT_NO_FATAL_FAILURE(launch("success", EXIT_SUCCESS, {"status"}));
    EXPECT_EQ(output, "{\"status\":\"idle\"}\n");
}

TEST_F(HooksFixture, MaintenanceNonRootUsesSudoForAptHelperAndPrivateInput) {
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    const auto verify = [&](const char* operation, const std::string& input) {
        EXPECT_TRUE(logs.empty()) << logs;
        const auto actual = json::parse(output);
        EXPECT_EQ(actual.at("path"), "/usr/bin/sudo");
        EXPECT_EQ(actual.at("argv"), json::array({"/usr/bin/sudo", "-n", "-k", "-u", "root", "--",
                  "/opt/komari/patchkit/apt-maintenance", operation}));
        EXPECT_EQ(actual.at("env"), json::array({"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}));
        EXPECT_EQ(actual.at("stdin"), input);
    };
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"update"}));
    verify("update", "");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"upgrade"}));
    verify("upgrade", "");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"update", "libstdc++6"}));
    verify("upgrade-package", "libstdc++6\n");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"update", "g++"}));
    verify("upgrade-package", "g++\n");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"update", "0z"}));
    verify("upgrade-package", "0z\n");
    const std::string longest = "a.b-" + std::string(251, '9');
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-closed-input", 0, {"update", longest.c_str()}));
    verify("upgrade-package", longest + "\n");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-remote", 0, {"update", longest.c_str()}));
    verify("upgrade-package", longest + "\n0123456789012345\n");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-remote", 0, {"upgrade"}));
    verify("upgrade", "0123456789012345\n");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-remote", 0, {"update"}));
    verify("update", "0123456789012345\n");
}

TEST_F(HooksFixture, MaintenanceNonRootUsesSudoForDnfHelper) {
    if (has_manager("apt")) GTEST_SKIP() << "apt has auto-detection priority on this host";
    ASSERT_NO_FATAL_FAILURE(ensure_manager("dnf"));
    const auto verify = [&](const char* operation, const std::string& input) {
        EXPECT_TRUE(logs.empty()) << logs;
        const auto actual = json::parse(output);
        EXPECT_EQ(actual.at("path"), "/usr/bin/sudo");
        EXPECT_EQ(actual.at("argv"), json::array({"/usr/bin/sudo", "-n", "-k", "-u", "root", "--",
                  "/opt/komari/patchkit/dnf-maintenance", operation}));
        EXPECT_EQ(actual.at("env"), json::array({"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}));
        EXPECT_EQ(actual.at("stdin"), input);
    };
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"update"}));
    verify("update", "");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"upgrade"}));
    verify("upgrade", "");
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged", 0, {"update", "kernel-core"}));
    verify("upgrade-package", "kernel-core\n");
}

TEST_F(HooksFixture, MaintenanceRootInstallsAndExecutesAptHelperDirectly) {
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"update"}));
    EXPECT_TRUE(logs.empty()) << logs;
    {
        const auto actual = json::parse(output);
        EXPECT_EQ(actual.at("path"), "/opt/komari/patchkit/apt-maintenance");
        EXPECT_EQ(actual.at("argv"), json::array({"/opt/komari/patchkit/apt-maintenance", "update"}));
        EXPECT_EQ(actual.at("env"), json::array({"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}));
        EXPECT_EQ(actual.at("stdin"), "");
    }
    expect_mode_owner("/opt/komari/patchkit", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/run", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
    EXPECT_FALSE(exists("/opt/komari/patchkit/dnf-maintenance"));
    EXPECT_EQ(entries("/etc/sudoers.d"), sudoers_before_);

    ASSERT_NO_FATAL_FAILURE(launch("remote", 0, {"update", "libstdc++6"}));
    const auto remote = json::parse(output);
    EXPECT_EQ(remote.at("argv"), json::array({"/opt/komari/patchkit/apt-maintenance", "upgrade-package"}));
    EXPECT_EQ(remote.at("stdin"), "libstdc++6\n0123456789012345\n");

    ASSERT_NO_FATAL_FAILURE(launch("closed-input", 0, {"upgrade"}));
    const auto closed = json::parse(output);
    EXPECT_EQ(closed.at("argv"), json::array({"/opt/komari/patchkit/apt-maintenance", "upgrade"}));
    EXPECT_EQ(closed.at("stdin"), "");
}

TEST_F(HooksFixture, MaintenanceRootInstallsAndExecutesDnfHelperDirectly) {
    if (has_manager("apt")) GTEST_SKIP() << "apt has auto-detection priority on this host";
    ASSERT_NO_FATAL_FAILURE(ensure_manager("dnf"));
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", 0, {"upgrade"}));
    EXPECT_TRUE(logs.empty()) << logs;
    const auto actual = json::parse(output);
    EXPECT_EQ(actual.at("path"), "/opt/komari/patchkit/dnf-maintenance");
    EXPECT_EQ(actual.at("argv"), json::array({"/opt/komari/patchkit/dnf-maintenance", "upgrade"}));
    EXPECT_EQ(actual.at("env"), json::array({"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}));
    expect_mode_owner("/opt/komari/patchkit/dnf-maintenance", 0755, 0);
    EXPECT_FALSE(exists("/opt/komari/patchkit/apt-maintenance"));
    EXPECT_EQ(entries("/etc/sudoers.d"), sudoers_before_);
}

TEST_F(HooksFixture, MaintenanceRootAcceptsAgentOwnedKomariParent) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::chown("/opt/komari", account->pw_uid, account->pw_gid), 0);
    ASSERT_NO_FATAL_FAILURE(write_file("/opt/komari/patchkit-agent", "#!/bin/sh\necho test\n", 0755,
                                       static_cast<int>(account->pw_uid)));
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", EXIT_SUCCESS, {"update"}));
    EXPECT_TRUE(logs.empty()) << logs;
    const auto actual = json::parse(output);
    EXPECT_EQ(actual.at("path"), "/opt/komari/patchkit/apt-maintenance");
    expect_mode_owner("/opt/komari", 0755, account->pw_uid);
    expect_mode_owner("/opt/komari/patchkit", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/run", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
    EXPECT_EQ(entries("/etc/sudoers.d"), sudoers_before_);
}

TEST_F(HooksFixture, MaintenanceRootFallsBackToKomariOwnerWhenBinaryIsAbsent) {
    const struct passwd* account = nobody_account();
    ASSERT_NE(account, nullptr);
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::chown("/opt/komari", account->pw_uid, account->pw_gid), 0);
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", EXIT_SUCCESS, {"update"}));
    EXPECT_TRUE(logs.empty()) << logs;
    const auto actual = json::parse(output);
    EXPECT_EQ(actual.at("path"), "/opt/komari/patchkit/apt-maintenance");
    expect_mode_owner("/opt/komari", 0755, account->pw_uid);
    expect_mode_owner("/opt/komari/patchkit", 0755, 0);
    expect_mode_owner("/opt/komari/patchkit/apt-maintenance", 0755, 0);
}

TEST_F(HooksFixture, MaintenanceRootReportsHookSetupErrors) {
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_EQ(::symlink("/tmp", "/opt/komari"), 0);
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", EXIT_FAILURE, {"update"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("symlink not allowed: /opt/komari"), std::string::npos) << logs;
    ASSERT_EQ(::unlink("/opt/komari"), 0);

    ASSERT_EQ(::mkdir("/opt/komari", 0755), 0);
    ASSERT_EQ(::symlink("/tmp", "/opt/komari/patchkit"), 0);
    ASSERT_NO_FATAL_FAILURE(launch("maintenance", EXIT_FAILURE, {"update"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("symlink not allowed: /opt/komari/patchkit"), std::string::npos) << logs;
    ASSERT_EQ(::unlink("/opt/komari/patchkit"), 0);
    EXPECT_EQ(entries("/etc/sudoers.d"), sudoers_before_);
}

TEST_F(HooksFixture, MaintenanceUsageAndTaskIdValidation) {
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

    if (!has_manager("apt") && !has_manager("dnf")) {
        ASSERT_NO_FATAL_FAILURE(launch("maintenance", 1, {"update"}));
        EXPECT_TRUE(output.empty());
        EXPECT_NE(logs.find("no supported package manager"), std::string::npos) << logs;
    }
}

TEST_F(HooksFixture, MaintenancePropagatesFailuresAndLaunchErrors) {
    ASSERT_NO_FATAL_FAILURE(ensure_manager("apt"));
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-helper-failed", 100, {"upgrade"}));
    EXPECT_EQ(output.find("PATCHKIT/"), std::string::npos);
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-exec-failed", 126, {"update"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("/usr/bin/sudo"), std::string::npos) << logs;
    ASSERT_NO_FATAL_FAILURE(launch("unprivileged-pipe-failed", 1, {"update", "curl"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("prepare input"), std::string::npos) << logs;

    ASSERT_NO_FATAL_FAILURE(launch("helper-failed", 100, {"upgrade"}));
    EXPECT_EQ(output.find("PATCHKIT/"), std::string::npos);
    ASSERT_NO_FATAL_FAILURE(launch("exec-failed", 126, {"update"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("/opt/komari/patchkit/apt-maintenance"), std::string::npos) << logs;
    ASSERT_NO_FATAL_FAILURE(launch("pipe-failed", 1, {"update", "curl"}));
    EXPECT_TRUE(output.empty());
    EXPECT_NE(logs.find("prepare input"), std::string::npos) << logs;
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

TEST(StatusValidation, TaskIdsRequireExactlySixteenDigits) {
    EXPECT_TRUE(patchkit::valid_task_id("0123456789012345"));
    EXPECT_FALSE(patchkit::valid_task_id("012345678901234"));
    EXPECT_FALSE(patchkit::valid_task_id("01234567890123456"));
    EXPECT_FALSE(patchkit::valid_task_id("012345678901234x"));
    EXPECT_FALSE(patchkit::valid_task_id("0123456789012345\n"));
    EXPECT_FALSE(patchkit::valid_task_id(""));
}
} // namespace

// The only real exec allowed here is GLib re-launching this test fixture and
// visudo; maintenance handoffs to sudo or a root helper are captured instead.
extern "C" int __real_execve(const char*, char* const[], char* const[]);
extern "C" int __wrap_execve(const char* path, char* const argv[], char* const env[]) {
    if (executable && path && std::string_view(path) == executable) return __real_execve(path, argv, env);
    const std::string_view target = path ? path : "";
    const bool captured = target == "/usr/bin/sudo" || target == "/opt/komari/patchkit/apt-maintenance" ||
                          target == "/opt/komari/patchkit/dnf-maintenance";
    if (!captured) return __real_execve(path, argv, env);
    if (scenario == "exec-failed" || scenario == "unprivileged-exec-failed") {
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
    const bool helper_failed = scenario == "helper-failed" || scenario == "unprivileged-helper-failed";
    std::exit(helper_failed ? 100 : 0);
}

int main(int argc, char** argv) {
    if (argc >= 3 && std::string_view(argv[1]) == "--fixture") {
        scenario = argv[2];
        const bool unprivileged = scenario.rfind("unprivileged", 0) == 0;
        g_unsetenv("PATCHKIT_MAX_OUTPUT_KIB");
        g_unsetenv("PATCHKIT_TASK_ID");
        if (scenario == "remote" || scenario == "unprivileged-remote")
            g_setenv("PATCHKIT_TASK_ID", "0123456789012345", TRUE);
        if (scenario == "bad-id") g_setenv("PATCHKIT_TASK_ID", "01234567890\n2345", TRUE);
        if (scenario == "bad-capture") g_setenv("PATCHKIT_TASK_ID", "private", TRUE);
        if (scenario == "large") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "64", TRUE);
        if (scenario == "bad-env") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "private", TRUE);
        if (scenario == "empty-env") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "", TRUE);
        if (scenario == "low-env") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "63", TRUE);
        if (scenario == "high-env") g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "8193", TRUE);
        if (scenario == "write-error" && !std::freopen("/dev/full", "w", stdout)) return 2;
        if (scenario == "maintenance" || unprivileged) g_setenv("PATCHKIT_MAX_OUTPUT_KIB", "private", TRUE);
        if (scenario == "closed-input" || scenario == "unprivileged-closed-input") ::close(STDIN_FILENO);
        if (scenario == "pipe-failed" || scenario == "unprivileged-pipe-failed") {
            // Only one free descriptor, so opening a pair must fail.
            const rlimit limit{4, 4};
            if (setrlimit(RLIMIT_NOFILE, &limit) != 0) return 3;
        }
        if (scenario == "deploy-fsize-limit") {
            std::signal(SIGXFSZ, SIG_IGN);
            const rlimit limit{100, 100};
            if (setrlimit(RLIMIT_FSIZE, &limit) != 0) return 3;
        }
        if (unprivileged && geteuid() == 0) {
            if (setgroups(0, nullptr) != 0 || setgid(65534) != 0 || setuid(65534) != 0) return 3;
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
