#include "backend.hpp"
#include "protocol.hpp"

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
using namespace std::chrono_literals;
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
    Watchdog(GCancellable* cancel, const std::string& action)
        : worker_([this, cancel, &action] {
            const auto start = std::chrono::steady_clock::now();
            std::unique_lock lock(mutex_);
            if (wake_.wait_until(lock, start + 85s, [this] { return done_; })) return;
            lock.unlock();
            g_cancellable_cancel(cancel);
            lock.lock();
            if (wake_.wait_until(lock, start + 90s, [this] { return done_; })) return;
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

int run(const std::string& action, bool verbose) {
    g_autoptr(GCancellable) cancel = g_cancellable_new();
    std::string backend;
    std::string output;
    auto status = EXIT_FAILURE;
    try {
        if (verbose) spdlog::info("Starting {}", action);
        Watchdog watchdog(cancel, action);
        auto data = patchkit::collect(action, backend, cancel);
        if (g_cancellable_is_cancelled(cancel)) throw Failure("TIMEOUT");
        output = frame(action, backend, std::move(data));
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

int main(int argc, char** argv) {
    CLI::App app{"Read-only Komari PatchKit collector", "patchkit"};
    std::string action;
    bool verbose = false;
    app.add_option("action", action, "Check capabilities or list updates")
        ->required()->check(CLI::IsMember({"doctor", "scan"}));
    app.add_flag("-v,--verbose", verbose, "Write diagnostic messages to stderr");
    app.set_version_flag("--version", PATCHKIT_VERSION);
    try {
        app.parse(argc, argv);
    } catch (const CLI::ParseError& error) {
        if (error.get_exit_code() == 0) return app.exit(error);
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
    return run(action, verbose);
}
