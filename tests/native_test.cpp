#include "protocol.hpp"

#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
using nlohmann::json;
using patchkit::Failure;
using patchkit::Inventory;
using patchkit::frame;

void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

json decode(const std::string& wire) {
    const std::string prefix = "PATCHKIT/1 ";
    require(wire.size() <= 65536, "frame exceeds 64 KiB");
    require(wire.compare(0, prefix.size(), prefix) == 0, "wrong protocol prefix");
    require(wire.find('\n') == wire.size() - 1, "expected one trailing LF");
    auto data = json::parse(wire.substr(prefix.size()));
    require(data.at("schema") == 1 && data.at("collector_version") == PATCHKIT_VERSION,
            "unexpected schema or collector version");
    const auto time = data.at("collected_at").get<std::string>();
    require(time.size() == 20 && time[10] == 'T' && time[19] == 'Z', "timestamp must be UTC");
    return data;
}

void identities() {
    Inventory inventory;
    const std::string id = "kernel;2:6.2-3.el9;x86_64;updates";
    inventory.candidate(id, false);
    inventory.candidate(id, true);
    inventory.candidate(id, false);
    inventory.candidate("kernel;2:6.2-3.el9;x86_64;another", false);
    inventory.candidate("kernel;2:6.2-3.el9;aarch64;updates", false);
    require(inventory.rows().size() == 3, "deduplicate by full ID");
    for (auto version : {"5.9", "5.10", "5.9", "invalid\n", ""}) {
        inventory.installed("kernel", "x86_64", version);
    }
    inventory.installed("other", "aarch64", "1");
    inventory.restart(id, "security-system");
    inventory.restart("kernel;2:6.2-3.el9;x86_64;another", "private text");

    const auto data = decode(frame("scan", "dnf", inventory.finish(false)));
    require(data.at("status") == "ok" && data.at("error").is_null(), "success envelope");
    require(data.at("counts") == json{{"updates", 3}, {"security_marked", 1}, {"unclassified", 2}},
            "security counts");
    require(data.at("reboot_required").is_null() && data.at("reboot_source").is_null() &&
            data.at("metadata_refreshed_at").is_null(), "absence of evidence must remain unknown");
    const auto& rows = data.at("packages");
    require(rows.at(0) == json{
        {"id", id}, {"name", "kernel"}, {"arch", "x86_64"}, {"candidate", "2:6.2-3.el9"},
        {"installed", {"5.9", "5.10"}}, {"classification", "security"},
        {"evidence", "packagekit.info.security"}, {"restart", "security-system"},
    }, "full identity and sticky security classification");
    require(rows.at(1).at("installed") == rows.at(0).at("installed") &&
            rows.at(1).at("restart").is_null(), "version and restart use different identities");
    require(rows.at(2).at("installed") == json::array() && rows.at(2).at("classification") == "unknown" &&
            rows.at(2).at("evidence") == "packagekit.info.unmarked", "other architecture");
}

void unsafe_ids() {
    Inventory inventory;
    const std::string too_long(513, 'x');
    const std::string invalid[] = {
        "", "pkg;1;arch", "pkg;1;;repo", ";1;arch;", "pkg;;arch;", "pkg;1;arch;repo;extra",
        "pkg;1;arch;https://user:secret@host", "pkg;1;arch;repo\n", "pkg;1;arch;a//b",
        "pkg;" + too_long + ";arch;", "pkg;1;arch;" + too_long,
    };
    for (const auto& id : invalid) {
        try {
            inventory.candidate(id, false);
            throw std::runtime_error("invalid ID accepted");
        } catch (const Failure& error) {
            require(std::string(error.what()) == "PACKAGE_INVALID", "invalid ID must be redacted");
        }
    }
    require(inventory.rows().empty(), "invalid ID should leave no rows");
    inventory.candidate("libc++;1:3.0~rc1^1%2;i386;deb/main", false);
    inventory.candidate("pkg;1;arch;", false);
    inventory.candidate(std::string(512, 'x') + ";1;arch;" + std::string(512, 'r'), false);
    require(inventory.rows().size() == 3, "valid PackageKit fields");
}

void envelopes() {
    for (auto backend : {"apt", "aptcc", "dnf", "dnf5"}) {
        const auto data = decode(frame("scan", backend, Inventory{}.finish(false)));
        require(data.at("action") == "scan" && data.at("backend") == backend, "scan envelope");
        require(data.at("counts").at("updates") == 0 && data.at("packages") == json::array() &&
                data.at("truncated") == false, "empty scan");
    }
    const json doctor = {
        {"packagekit_version", "1.2.8"},
        {"capabilities", {{"query", true}, {"detail", true}, {"refresh", "unknown"},
                          {"install", "unknown"}, {"simulate", "unknown"}}},
    };
    const auto data = decode(frame("doctor", "aptcc", doctor));
    require(data.at("action") == "doctor" && data.at("capabilities") == doctor.at("capabilities") &&
            !data.contains("packages"), "doctor envelope");
    const auto error = decode(frame("scan", "apt", Failure("TRANSACTION_FAILED")));
    require(error.at("status") == "error" && error.at("error").at("code") == "TRANSACTION_FAILED" &&
            error.at("backend") == "apt" && !error.contains("counts"), "failed query is not zero");
    const Failure unsafe("secret diagnostic");
    require(std::string(unsafe.what()) == "INTERNAL_ERROR", "unknown exception text");
    const auto wire = frame("secret action", "secret backend", unsafe);
    const auto redacted = decode(wire);
    require(wire.find("secret") == std::string::npos && redacted.at("action") == "invalid" &&
            redacted.at("backend").is_null() && redacted.at("error").at("code") == "INTERNAL_ERROR",
            "unknown action, backend and diagnostic must be redacted");
}

void truncation() {
    Inventory inventory;
    for (int i = 0; i < 2000; ++i) {
        inventory.candidate("test-" + std::to_string(i) + ";1:3.0~rc;i386;deb/main", i % 2 == 0);
    }
    const auto scan = inventory.finish(true);
    const auto data = decode(frame("scan", "apt", scan));
    require(data.at("truncated") == true && data.at("reboot_required") == true &&
            data.at("reboot_source") == "/run/reboot-required", "truncation and reboot evidence");
    require(data.at("counts") == json{{"updates", 2000}, {"security_marked", 1000}, {"unclassified", 1000}},
            "truncation must preserve totals");
    const auto& visible = data.at("packages");
    const auto& all = scan.at("packages");
    require(!visible.empty() && visible.size() < all.size() &&
            std::equal(visible.begin(), visible.end(), all.begin()), "whole rows in source order");
}

void exact_boundary() {
    Inventory inventory;
    inventory.candidate("app;2;amd64;", true);
    inventory.installed("app", "amd64", "1");
    auto scan = inventory.finish(false);
    auto& versions = scan.at("packages").at(0).at("installed");
    // Each extra installed version adds two quotes and a comma.
    auto remaining = 65536 - frame("scan", "apt", scan).size();
    while (remaining > 515) {
        const auto bytes = std::min<std::size_t>(515, remaining - 4);
        const auto number = std::to_string(versions.size());
        versions.push_back(number + std::string(bytes - 3 - number.size(), 'x'));
        remaining -= bytes;
    }
    versions.push_back(std::string(remaining - 3, 'v'));
    const auto exact = frame("scan", "apt", scan);
    require(exact.size() == 65536 && decode(exact).at("truncated") == false, "exactly 64 KiB fits");
    versions.at(0) = "11";
    const auto over = decode(frame("scan", "apt", scan));
    require(over.at("truncated") == true && over.at("packages").empty() &&
            over.at("counts").at("updates") == 1, "one byte over drops the entire row");
}
} // namespace

int main() {
    try {
        identities();
        unsafe_ids();
        envelopes();
        truncation();
        exact_boundary();
    } catch (const std::exception& error) {
        std::cerr << "native test failed: " << error.what() << '\n';
        return 1;
    }
    return 0;
}
