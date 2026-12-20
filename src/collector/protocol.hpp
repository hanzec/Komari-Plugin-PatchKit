#pragma once

#include <cstddef>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include <nlohmann/json.hpp>

namespace patchkit {

// Only a known protocol code may leave the collector, including through what().
class Failure final : public std::runtime_error {
public:
    explicit Failure(std::string_view code);
};

bool supported_backend(std::string_view backend);

class Inventory {
public:
    void candidate(const std::string& id, bool security);
    void installed(const std::string& name, const std::string& arch, const std::string& version);
    void restart(const std::string& id, const std::string& value);

    const nlohmann::json& rows() const { return rows_; }
    nlohmann::json finish(bool reboot_flag);

private:
    nlohmann::json rows_ = nlohmann::json::array();
    std::map<std::string, std::size_t> index_;
    std::map<std::pair<std::string, std::string>, std::vector<std::string>> versions_;
};

std::string frame(const std::string& action, const std::string& backend, nlohmann::json payload);
std::string frame(const std::string& action, const std::string& backend, const Failure& failure);

} // namespace patchkit
