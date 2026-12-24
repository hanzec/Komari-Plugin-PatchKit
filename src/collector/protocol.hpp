#pragma once

#include <cstddef>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include <nlohmann/json.hpp>

namespace patchkit {

// Stable error codes shared by the collector. protocol.cpp keeps the literal
// wire table; internal callers use these names instead of repeating strings.
namespace error_code {
inline constexpr const char* bus_unavailable = "BUS_UNAVAILABLE";
inline constexpr const char* service_unavailable = "SERVICE_UNAVAILABLE";
inline constexpr const char* backend_unsupported = "BACKEND_UNSUPPORTED";
inline constexpr const char* query_unsupported = "QUERY_UNSUPPORTED";
inline constexpr const char* not_authorized = "NOT_AUTHORIZED";
inline constexpr const char* transaction_failed = "TRANSACTION_FAILED";
inline constexpr const char* package_invalid = "PACKAGE_INVALID";
inline constexpr const char* timeout = "TIMEOUT";
inline constexpr const char* invalid_action = "INVALID_ACTION";
inline constexpr const char* internal_error = "INTERNAL_ERROR";
} // namespace error_code

inline constexpr std::size_t min_output_kib = 64;
inline constexpr std::size_t max_output_kib = 8192;
inline constexpr std::size_t default_output_kib = 4096;
constexpr bool valid_output_kib(std::size_t value) {
    return value >= min_output_kib && value <= max_output_kib;
}

// PackageKit IDs have four ';'-separated fields: name, version, architecture
// and repository. Fields are capped at 512 bytes. APT maintenance package
// names use a narrower lowercase Debian rule.
namespace validation {
inline constexpr std::size_t max_field_length = 512;
inline constexpr std::size_t min_package_length = 2;
inline constexpr std::size_t max_package_length = 255;
inline constexpr std::string_view field_punctuation = "._+:~^%-";
inline constexpr std::string_view package_punctuation = ".+-";

constexpr bool ascii_digit(char c) { return c >= '0' && c <= '9'; }
constexpr bool ascii_lower(char c) { return c >= 'a' && c <= 'z'; }
constexpr bool ascii_upper(char c) { return c >= 'A' && c <= 'Z'; }
constexpr bool ascii_alnum(char c) { return ascii_lower(c) || ascii_upper(c) || ascii_digit(c); }
} // namespace validation

// Only a known protocol code may leave the collector, including through what().
class Failure final : public std::runtime_error {
public:
    explicit Failure(std::string_view code);
};

bool supported_backend(std::string_view backend);
bool valid_field(std::string_view field, bool repository = false);
bool valid_package(std::string_view name);

class Inventory {
public:
    struct Candidate {
        std::string id, name, arch;
        bool security;
        const char* evidence;
        std::optional<std::string> restart;
    };

    void candidate(const std::string& id, std::string_view info);
    void installed(const std::string& name, const std::string& arch, const std::string& version);
    void restart(const std::string& id, const std::string& value);

    const std::vector<Candidate>& rows() const { return rows_; }
    nlohmann::json finish(bool reboot_flag);

private:
    std::vector<Candidate> rows_;
    std::map<std::string, std::size_t> index_;
    std::map<std::pair<std::string, std::string>, std::vector<std::string>> versions_;
};

std::string frame(const std::string& action, const std::string& backend, nlohmann::json payload,
                  std::size_t limit_kib = default_output_kib);
std::string frame(const std::string& action, const std::string& backend, const Failure& failure);

} // namespace patchkit
