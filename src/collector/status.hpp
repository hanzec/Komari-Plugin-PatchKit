#pragma once

#include <nlohmann/json.hpp>
#include <string_view>
#include <sys/types.h>

namespace patchkit {
bool valid_package(std::string_view name);
bool valid_task_id(std::string_view id);
nlohmann::json maintenance_status(const char* path, uid_t owner);
} // namespace patchkit
