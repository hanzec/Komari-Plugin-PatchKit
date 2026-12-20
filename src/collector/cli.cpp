#include "cli.hpp"
#include "protocol.hpp"

#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <thread>

#include <CLI/CLI.hpp>
#include <spdlog/sinks/stdout_sinks.h>
#include <spdlog/spdlog.h>
#include <unistd.h>

namespace {
using patchkit::Failure;
using patchkit::frame;

// The Agent merges stdout and stderr. Never print arbitrary command-line,
// GLib or D-Bus diagnostics into a protocol frame.
int emit(const std::string& wire, int status) {
    return std::fwrite(wire.data(), 1, wire.size(), stdout) == wire.size() &&
           std::fflush(stdout) == 0 ? status : EXIT_FAILURE;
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
            const auto wire = frame(action, "", Failure("TIMEOUT"));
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
        if (g_cancellable_is_cancelled(cancel)) throw Failure("TIMEOUT");
        output = frame(action, backend, std::move(data), limit_kib);
        status = EXIT_SUCCESS;
    } catch (const Failure& error) {
        const auto code = g_cancellable_is_cancelled(cancel) ? "TIMEOUT" : error.what();
        if (verbose) spdlog::error("{} failed: {}", action, code);
        output = frame(action, backend, Failure(code));
    } catch (...) {
        if (verbose) spdlog::error("{} failed: INTERNAL_ERROR", action);
        output = frame(action, backend, Failure("INTERNAL_ERROR"));
    }
    if (verbose && status == EXIT_SUCCESS) spdlog::info("{} completed ({})", action, backend);
    return emit(output, status);
}
} // namespace

int patchkit::run_cli(int argc, char** argv, Query& query, Deadlines deadlines) {
    CLI::App app{"Read-only Komari PatchKit collector", "patchkit"};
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
        return emit(frame("invalid", "", Failure("INVALID_ACTION")), EXIT_FAILURE);
    }

    // Only accept a complete decimal integer. Reject signs, suffixes and
    // overflow before contacting PackageKit or multiplying by 1024.
    std::size_t limit_kib = 0;
    const auto end = limit_text.data() + limit_text.size();
    const auto parsed = std::from_chars(limit_text.data(), end, limit_kib);
    // CLI11 ignores empty environment values. An explicit CLI value still wins.
    const bool ignored_env = limit_option->empty() && std::getenv(limit_env) != nullptr;
    if (ignored_env || parsed.ec != std::errc{} || parsed.ptr != end || !patchkit::valid_output_kib(limit_kib)) {
        return emit(frame("invalid", "", Failure("INVALID_ACTION")), EXIT_FAILURE);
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
