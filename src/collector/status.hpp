#pragma once

#include "protocol.hpp"

#include <nlohmann/json.hpp>
#include <string_view>
#include <sys/types.h>

namespace patchkit {
inline constexpr std::size_t task_id_length = 16;
bool valid_task_id(std::string_view id);
nlohmann::json maintenance_status(const char* path, uid_t owner);
} // namespace patchkit
