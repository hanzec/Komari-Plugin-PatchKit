#include "protocol.hpp"

#include <algorithm>
#include <ctime>

namespace patchkit {
using nlohmann::json;

namespace {
constexpr std::string_view prefix = "PATCHKIT/2 ";

struct Error {
    const char* code;
    const char* message;
};

// Keep each entry as a literal code/message pair: the cross-language contract
// test extracts the stable error code list from this table.
constexpr Error errors[] = {
    {"BUS_UNAVAILABLE", "无法连接系统 D-Bus。"},
    {"SERVICE_UNAVAILABLE", "无法读取 PackageKit 服务状态。"},
    {"BACKEND_UNSUPPORTED", "暂不支持此 PackageKit 后端。"},
    {"QUERY_UNSUPPORTED", "后端不支持 GetUpdates 查询。"},
    {"NOT_AUTHORIZED", "当前运行身份未获查询授权。"},
    {"TRANSACTION_FAILED", "PackageKit 查询事务失败。"},
    {"PACKAGE_INVALID", "PackageKit 返回的包标识无效或不适合回传。"},
    {"TIMEOUT", "采集器查询超时。"},
    {"INVALID_ACTION", "仅支持 doctor 和 scan，输出上限须为 64–8192 KiB 的整数。"},
};

Error lookup(std::string_view code) {
    for (auto error : errors) {
        if (code == error.code) return error;
    }
    return {error_code::internal_error, "采集器内部错误。"};
}

std::string take_field(std::string_view& id) {
    const auto end = id.find(';');
    if (end == std::string_view::npos || !valid_field(id.substr(0, end))) {
        throw Failure(error_code::package_invalid);
    }
    const auto field = id.substr(0, end);
    id.remove_prefix(end + 1);
    return std::string(field);
}

std::string timestamp() {
    const auto now = std::time(nullptr);
    std::tm utc{};
    char buffer[21];
    if (!gmtime_r(&now, &utc) || !std::strftime(buffer, sizeof buffer, "%Y-%m-%dT%H:%M:%SZ", &utc)) {
        throw Failure(error_code::internal_error);
    }
    return buffer;
}

constexpr struct {
    std::string_view info;
    const char* evidence;
} info_evidence[] = {
    {"security", "packagekit.info.security"},
    {"important", "packagekit.info.important"},
    {"critical", "packagekit.info.critical"},
    {"bugfix", "packagekit.info.bugfix"},
    {"enhancement", "packagekit.info.enhancement"},
    {"normal", "packagekit.info.normal"},
    {"low", "packagekit.info.low"},
    {"unknown", "packagekit.info.unknown"},
};

// Unknown or unsupported InfoEnum strings fall back to the stable unknown
// evidence value; only the exact "security" value marks a security update.
const char* evidence_for_info(std::string_view info) {
    for (const auto& entry : info_evidence) {
        if (info == entry.info) return entry.evidence;
    }
    return "packagekit.info.unknown";
}

std::string encode(const std::string& action, const std::string& backend, json payload,
                   const Failure* failure, std::size_t limit_kib) {
    if (!valid_output_kib(limit_kib)) throw Failure(error_code::invalid_action);
    const auto max_bytes = limit_kib * 1024;
    const bool valid_action = action == "doctor" || action == "scan";
    const bool valid_backend = supported_backend(backend);
    if (!failure && !valid_action) throw Failure(error_code::invalid_action);
    if (!failure && !valid_backend) throw Failure(error_code::backend_unsupported);
    if (!payload.is_object()) throw Failure(error_code::internal_error);

    payload["schema"] = 2;
    payload["collector_version"] = PATCHKIT_VERSION;
    payload["action"] = valid_action ? action : "invalid";
    payload["status"] = failure ? "error" : "ok";
    payload["backend"] = valid_backend ? json(backend) : json(nullptr);
    payload["collected_at"] = timestamp();
    if (failure) {
        const auto error = lookup(failure->what());
        payload["error"] = {{"code", error.code}, {"message", error.message}};
    } else {
        payload["error"] = nullptr;
    }

    if (payload.contains("packages")) {
        auto& packages = payload.at("packages");
        if (!packages.is_array()) throw Failure(error_code::internal_error);
        auto rows = std::exchange(packages, json::array());
        // Reserve the full envelope, LF, and "false" (one byte longer than "true").
        payload["truncated"] = false;
        const auto base = prefix.size() + payload.dump().size() + 1;
        if (base > max_bytes) throw Failure(error_code::internal_error);
        auto remaining = max_bytes - base;
        for (auto& row : rows) {
            const auto bytes = row.dump().size();
            const std::size_t separator = packages.empty() ? 0 : 1;
            if (separator > remaining || bytes > remaining - separator) {
                payload["truncated"] = true;
                break;
            }
            remaining -= separator + bytes;
            packages.push_back(std::move(row));
        }
    }

    auto wire = std::string(prefix) + payload.dump() + '\n';
    if (wire.size() > max_bytes) throw Failure(error_code::internal_error);
    return wire;
}
} // namespace

Failure::Failure(std::string_view code) : std::runtime_error(lookup(code).code) {}

bool supported_backend(std::string_view backend) {
    return backend == "apt" || backend == "aptcc" || backend == "dnf" || backend == "dnf5";
}

bool valid_field(std::string_view field, bool repository) {
    if (field.size() > validation::max_field_length || (field.empty() && !repository)) return false;
    if (repository && field.find("//") != std::string_view::npos) return false;
    return std::all_of(field.begin(), field.end(), [repository](char c) {
        if (repository && c == '/') return true;
        return validation::ascii_alnum(c) ||
               validation::field_punctuation.find(c) != std::string_view::npos;
    });
}

bool valid_package(std::string_view name) {
    const auto alnum = [](char c) { return validation::ascii_lower(c) || validation::ascii_digit(c); };
    return name.size() >= validation::min_package_length &&
           name.size() <= validation::max_package_length &&
           alnum(name.front()) && (alnum(name.back()) || name.back() == '+') &&
           std::all_of(name.begin(), name.end(), [alnum](char c) {
               return alnum(c) || validation::package_punctuation.find(c) != std::string_view::npos;
           });
}

void Inventory::candidate(const std::string& id, std::string_view info) {
    std::string_view remaining(id);
    const auto name = take_field(remaining);
    take_field(remaining); // Validate the version, which remains in the full ID.
    const auto arch = take_field(remaining);
    if (!valid_field(remaining, true)) throw Failure(error_code::package_invalid);

    // Only identical full IDs are duplicates. Security evidence is sticky; a
    // later security result replaces earlier unknown/non-security evidence.
    const bool security = info == "security";
    const char* evidence = evidence_for_info(info);
    const auto [entry, inserted] = index_.emplace(id, rows_.size());
    if (inserted) {
        rows_.push_back({id, name, arch, security, evidence, std::nullopt});
    } else if (security) {
        auto& row = rows_.at(entry->second);
        row.security = true;
        row.evidence = evidence;
    }
}

void Inventory::installed(const std::string& name, const std::string& arch, const std::string& version) {
    if (!valid_field(version)) return;
    auto& versions = versions_[{name, arch}];
    if (std::find(versions.begin(), versions.end(), version) == versions.end()) {
        versions.push_back(version);
    }
}

void Inventory::restart(const std::string& id, const std::string& value) {
    const auto entry = index_.find(id);
    if (entry == index_.end()) return;
    const bool valid = value == "none" || value == "application" || value == "session" ||
                       value == "system" || value == "security-session" || value == "security-system";
    rows_.at(entry->second).restart = valid ? std::optional<std::string>(value) : std::nullopt;
}

json Inventory::finish(bool reboot_flag) {
    std::size_t marked = 0;
    json packages = json::array();
    for (const auto& row : rows_) {
        const auto versions = versions_.find({row.name, row.arch});
        // The full PackageKit ID already carries the name, candidate and arch.
        // A false security flag only means there is no positive security marker.
        packages.push_back(json{
            {"id", row.id},
            {"installed", versions == versions_.end() ? json::array() : json(versions->second)},
            {"security", row.security},
            {"restart", row.restart ? json(*row.restart) : json(nullptr)},
            {"evidence", row.evidence},
        });
        if (row.security) ++marked;
    }
    const auto total = rows_.size();
    rows_.clear();
    index_.clear();
    versions_.clear();
    return {
        {"counts", {{"updates", total}, {"security_marked", marked}, {"unclassified", total - marked}}},
        {"packages", std::move(packages)},
        {"truncated", false},
        {"reboot_required", reboot_flag ? json(true) : json(nullptr)},
        {"reboot_source", reboot_flag ? json("/run/reboot-required") : json(nullptr)},
        {"metadata_refreshed_at", nullptr},
    };
}

std::string frame(const std::string& action, const std::string& backend, json payload, std::size_t limit_kib) {
    return encode(action, backend, std::move(payload), nullptr, limit_kib);
}

std::string frame(const std::string& action, const std::string& backend, const Failure& failure) {
    return encode(action, backend, json::object(), &failure, default_output_kib);
}

} // namespace patchkit
