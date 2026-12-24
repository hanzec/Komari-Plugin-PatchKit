#include "cli.hpp"
#include "deploy.hpp"
#include "protocol.hpp"
#include "status.hpp"

#include <algorithm>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <string_view>
#include <thread>

#include <CLI/CLI.hpp>
#include <spdlog/sinks/stdout_sinks.h>
#include <spdlog/spdlog.h>
#include <unistd.h>

namespace {
using patchkit::Failure;
using patchkit::frame;
namespace error_code = patchkit::error_code;

// The Agent merges stdout and stderr. Never print arbitrary command-line,
// GLib or D-Bus diagnostics into a protocol frame.
int emit(const std::string& wire, int status) {
    return std::fwrite(wire.data(), 1, wire.size(), stdout) == wire.size() &&
           std::fflush(stdout) == 0 ? status : EXIT_FAILURE;
}

// Arguments rejected before any backend query must still produce exactly one
// redacted invalid-action frame.
int emit_invalid_frame() {
    return emit(frame("invalid", "", Failure(error_code::invalid_action)), EXIT_FAILURE);
}

// Feed sudo an optional package and task ID on separate lines. Never inherit the
// terminal or let a caller append extra input to the privileged operation.
bool prepare_input(const std::string& line) {
    int fds[2];
    if (::pipe(fds) != 0) return false;
    // At most 273 bytes, smaller than PIPE_BUF even before the reader starts.
    const bool written = line.empty() ||
        ::write(fds[1], line.data(), line.size()) == static_cast<ssize_t>(line.size());
    ::close(fds[1]);
    const bool ready = written && ::dup2(fds[0], STDIN_FILENO) == STDIN_FILENO;
    if (fds[0] != STDIN_FILENO) ::close(fds[0]);
    return ready;
}

int maintenance(int argc, char** argv) {
    const bool update = std::string_view(argv[1]) == "update";
    const bool single = update && argc == 3 && patchkit::valid_package(argv[2]);
    if (argc != 2 && !single) {
        std::fputs("Usage: patchkit update [package]\n"
                   "       patchkit upgrade\n"
                   "Run patchkit --help to review the effects before proceeding.\n", stderr);
        return 2;
    }
    std::string input = single ? std::string(argv[2]) + '\n' : std::string{};
    if (const char* id = std::getenv("PATCHKIT_TASK_ID")) {
        if (!patchkit::valid_task_id(id)) {
            std::fputs("Invalid PATCHKIT_TASK_ID. Expected 16 digits.\n", stderr);
            return 2;
        }
        input.append(id).push_back('\n');
    }
    const std::string manager = patchkit::detect_manager();
    if (manager.empty()) {
        std::fputs("PatchKit: no supported package manager found (apt-get, dnf5, dnf)\n", stderr);
        return EXIT_FAILURE;
    }
    if (!prepare_input(input)) {
        std::fputs("Cannot prepare input for package maintenance.\n", stderr);
        return EXIT_FAILURE;
    }

    // Replace this process, preserving the helper's exit status and output.
    // No shell, package names in argv, inherited environment or query timeout.
    char refresh[] = "update";
    char upgrade[] = "upgrade";
    char package[] = "upgrade-package";
    char* action = single ? package : (update ? refresh : upgrade);
    char path[] = "PATH=/usr/sbin:/usr/bin:/sbin:/bin";
    char locale[] = "LC_ALL=C";
    char* env[] = {path, locale, nullptr};
    const std::string helper = "/opt/komari/patchkit/" + manager + "-maintenance";
    if (geteuid() == 0) {
        // A root Agent can run the embedded helper directly and needs no
        // sudoers rule; make sure the data directory and helper are present.
        std::string error;
        if (!patchkit::ensure_root_hooks(manager, error)) {
            std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
            return EXIT_FAILURE;
        }
        char* args[] = {const_cast<char*>(helper.c_str()), action, nullptr};
        ::execve(helper.c_str(), args, env);
        std::fprintf(stderr, "Cannot execute %s for package maintenance.\n", helper.c_str());
        return 126;
    }
    char sudo_path[] = "/usr/bin/sudo";
    char non_interactive[] = "-n";
    char ignore_cache[] = "-k";
    char run_as[] = "-u";
    char root[] = "root";
    char separator[] = "--";
    char* args[] = {sudo_path, non_interactive, ignore_cache, run_as, root, separator,
                    const_cast<char*>(helper.c_str()), action, nullptr};
    ::execve(sudo_path, args, env);
    std::fputs("Cannot execute /usr/bin/sudo for package maintenance.\n", stderr);
    return 126;
}

class Watchdog {
public:
    Watchdog(GCancellable* cancel, const std::string& action, patchkit::Deadlines deadlines)
        : worker_([this, cancel, &action, deadlines] {
            const auto start = std::chrono::steady_clock::now();
            std::unique_lock lock(mutex_);
            if (wake_.wait_until(lock, start + deadlines.cancel_after, [this] { return done_; })) return;
            lock.unlock();
            g_cancellable_cancel(cancel);
            lock.lock();
            if (wake_.wait_until(lock, start + deadlines.exit_after, [this] { return done_; })) return;
            // A native call may never respond to cancellation. The main
            // thread joins us before it writes, so only one frame can escape.
            const auto wire = frame(action, "", Failure(error_code::timeout));
            const auto written = ::write(STDOUT_FILENO, wire.data(), wire.size());
            (void)written;
            std::_Exit(EXIT_FAILURE);
        }) {}

    ~Watchdog() {
        {
            std::lock_guard lock(mutex_);
            done_ = true;
        }
        wake_.notify_one();
        worker_.join();
    }

private:
    std::mutex mutex_;
    std::condition_variable wake_;
    bool done_ = false;
    std::thread worker_;
};

int run(const std::string& action, bool verbose, std::size_t limit_kib,
        patchkit::Query& query, patchkit::Deadlines deadlines) {
    g_autoptr(GCancellable) cancel = g_cancellable_new();
    std::string backend;
    std::string output;
    auto status = EXIT_FAILURE;
    try {
        if (verbose) spdlog::info("Starting {}", action);
        Watchdog watchdog(cancel, action, deadlines);
        auto data = query(action, backend, cancel);
        if (g_cancellable_is_cancelled(cancel)) throw Failure(error_code::timeout);
        output = frame(action, backend, std::move(data), limit_kib);
        status = EXIT_SUCCESS;
    } catch (const Failure& error) {
        const auto code = g_cancellable_is_cancelled(cancel) ? error_code::timeout : error.what();
        if (verbose) spdlog::error("{} failed: {}", action, code);
        output = frame(action, backend, Failure(code));
    } catch (...) {
        if (verbose) spdlog::error("{} failed: {}", action, error_code::internal_error);
        output = frame(action, backend, Failure(error_code::internal_error));
    }
    if (verbose && status == EXIT_SUCCESS) spdlog::info("{} completed ({})", action, backend);
    return emit(output, status);
}
} // namespace

int patchkit::run_cli(int argc, char** argv, Query& query, Deadlines deadlines) {
    // Maintenance accepts exact argv forms only. Keep CLI11's query options,
    // environment overrides and argument normalization off this path.
    const std::string_view requested = argc > 1 ? argv[1] : "";
    if (requested == "version") return emit(std::string(PATCHKIT_VERSION) + "\n", EXIT_SUCCESS);
    if (requested == "deploy") return patchkit::run_deploy(argc, argv);
    if (requested == "update" || requested == "upgrade") return maintenance(argc, argv);
    if (requested == "status") {
        if (argc != 2) return emit("{\"error\":\"INVALID_ACTION\"}\n", 2);
        const auto result = maintenance_status("/opt/komari/patchkit/run/status", 0);
        return emit(result.dump() + '\n', result.contains("error") ? EXIT_FAILURE : EXIT_SUCCESS);
    }

    CLI::App app{"Komari PatchKit", "patchkit"};
    app.footer("  patchkit status            Read the current or last package maintenance task as JSON\n\n"
               "Package maintenance (APT/DNF; requires root-installed hooks or sudo, no options):\n"
               "  patchkit update            Refresh package indexes\n"
               "  patchkit upgrade           Upgrade installed packages\n"
               "  patchkit update <package>  Upgrade one installed package\n"
               "Both upgrades can take effect immediately without further confirmation.");
    std::string action;
    std::string limit_text = std::to_string(patchkit::default_output_kib);
    bool verbose = false;
    app.add_option("action", action, "Check capabilities or list updates")
        ->required()->check(CLI::IsMember({"doctor", "scan"}));
    app.add_flag("-v,--verbose", verbose, "Write diagnostic messages to stderr");
    constexpr auto limit_env = "PATCHKIT_MAX_OUTPUT_KIB";
    const auto* limit_option = app.add_option("--max-output-kib", limit_text, "Maximum frame size in KiB (64-8192)")
        ->envname(limit_env)->type_name("KIB")->capture_default_str();
    app.set_version_flag("--version", PATCHKIT_VERSION);
    try {
        app.parse(argc, argv);
    } catch (const CLI::ParseError& error) {
        if (error.get_exit_code() == 0) return app.exit(error);
        return emit_invalid_frame();
    }

    // Only accept a complete decimal integer. Reject signs, suffixes and
    // overflow before contacting PackageKit or multiplying by 1024.
    std::size_t limit_kib = 0;
    const auto end = limit_text.data() + limit_text.size();
    const auto parsed = std::from_chars(limit_text.data(), end, limit_kib);
    // CLI11 ignores empty environment values. An explicit CLI value still wins.
    const bool ignored_env = limit_option->empty() && std::getenv(limit_env) != nullptr;
    if (ignored_env || parsed.ec != std::errc{} || parsed.ptr != end || !patchkit::valid_output_kib(limit_kib)) {
        return emit_invalid_frame();
    }

    g_log_set_writer_func([](GLogLevelFlags, const GLogField*, gsize, gpointer) {
        return G_LOG_WRITER_HANDLED;
    }, nullptr, nullptr);
    g_set_print_handler([](const gchar*) {});
    g_set_printerr_handler([](const gchar*) {});
    if (verbose) {
        spdlog::set_default_logger(spdlog::stderr_logger_mt("patchkit"));
        spdlog::set_pattern("[%l] %v");
    }
    return run(action, verbose, limit_kib, query, deadlines);
}
