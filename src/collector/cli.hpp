#pragma once

#include "backend.hpp"

#include <chrono>

namespace patchkit {
using Query = decltype(collect);

struct Deadlines {
    std::chrono::milliseconds cancel_after = std::chrono::seconds(85);
    std::chrono::milliseconds exit_after = std::chrono::seconds(90);
};

// Installs process-wide GLib and spdlog handlers. Call once per process.
int run_cli(int argc, char** argv, Query& query, Deadlines deadlines = {});
} // namespace patchkit
