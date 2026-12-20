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

inline constexpr std::size_t default_output_kib = 4096;
constexpr bool valid_output_kib(std::size_t value) {
    return value >= 64 && value <= 8192;
}

// Only a known protocol code may leave the collector, including through what().
class Failure final : public std::runtime_error {
public:
    explicit Failure(std::string_view code);
};

bool supported_backend(std::string_view backend);

class Inventory {
public:
    struct Candidate {
        std::string id, name, arch;
        bool security;
        std::optional<std::string> restart;
    };

    void candidate(const std::string& id, bool security);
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
