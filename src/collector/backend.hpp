#pragma once

#include <string>

#include <gio/gio.h>
#include <nlohmann/json_fwd.hpp>

namespace patchkit {

nlohmann::json collect(const std::string& action, std::string& backend, GCancellable* cancel);

} // namespace patchkit
