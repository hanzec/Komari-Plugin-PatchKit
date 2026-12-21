#include "status.hpp"

#include <glib.h>

#include <algorithm>
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <sstream>
#include <sys/stat.h>
#include <unistd.h>

namespace patchkit {
using nlohmann::json;

bool valid_package(std::string_view name) {
    const auto alnum = [](char c) { return ('a' <= c && c <= 'z') || ('0' <= c && c <= '9'); };
    return name.size() >= 2 && name.size() <= 255 && alnum(name.front()) &&
           (alnum(name.back()) || name.back() == '+') &&
           std::all_of(name.begin(), name.end(), [alnum](char c) {
               return alnum(c) || c == '.' || c == '+' || c == '-';
           });
}

bool valid_task_id(std::string_view id) {
    return id.size() == 16 && id.find_first_not_of("0123456789") == std::string_view::npos;
}

namespace {
json unavailable() { return {{"error", "STATUS_UNAVAILABLE"}}; }

// Only read the small, atomically published record from apt-maintenance.
// No APT log, command output or unverified text is exposed to the Agent.
json decode(std::istream& input) {
    std::string id, action, package;
    long long started;
    int code, pid;
    if (!(input >> id >> action >> package >> started >> code >> pid) || input.get() != '\n')
        return unavailable();
    if (!valid_task_id(id) && (id.size() != 36 || !g_uuid_string_is_valid(id.c_str()) ||
                               id.find_first_of("ABCDEF") != std::string::npos)) return unavailable();
    const bool single = action == "upgrade-package";
    if (!single && action != "update" && action != "upgrade") return unavailable();
    if (single ? !valid_package(package) : package != "-") return unavailable();
    if (started <= 0 || code < -1 || code > 255 || pid <= 0) return unavailable();
    // Never keep reporting an interrupted writer as active after SIGKILL.
    if (code == -1 && ::kill(pid, 0) != 0 && errno == ESRCH) return unavailable();

    auto events = json::array();
    std::string stage, name;
    long long updated = started;
    while (input.peek() != EOF) {
        long long at;
        int progress;
        if (!(input >> at >> stage >> progress >> name) || input.get() != '\n') return unavailable();
        if (at < updated || progress < -1 || progress > 100 || events.size() >= 32) return unavailable();
        if (stage != "starting" && stage != "downloading" && stage != "installing" &&
            stage != "configuring" && stage != "finished") return unavailable();
        if (name != "-" && !valid_package(name)) return unavailable();
        events.push_back({{"at", at}, {"stage", stage}, {"progress", progress < 0 ? json(nullptr) : json(progress)},
                          {"current_package", name == "-" ? json(nullptr) : json(name)}});
        updated = at;
    }
    if (events.empty() || (code >= 0) != (stage == "finished")) return unavailable();
    const auto& last = events.back();
    return {{"task_id", id}, {"action", action}, {"package", single ? json(package) : json(nullptr)},
            {"status", code < 0 ? "running" : (code == 0 ? "success" : "failed")},
            {"stage", stage}, {"progress", last.at("progress")}, {"current_package", last.at("current_package")},
            {"started_at", started}, {"updated_at", updated},
            {"exit_code", code < 0 ? json(nullptr) : json(code)}, {"events", std::move(events)}};
}
} // namespace

json maintenance_status(const char* path, uid_t owner) {
    const int fd = ::open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) return errno == ENOENT ? json{{"status", "idle"}} : unavailable();
    struct stat info{};
    char buffer[16384];
    const bool trusted = !::fstat(fd, &info) && S_ISREG(info.st_mode) && info.st_uid == owner &&
                         !(info.st_mode & 022) && info.st_size > 0 && info.st_size <= static_cast<off_t>(sizeof(buffer));
    const auto size = trusted ? ::read(fd, buffer, sizeof(buffer)) : -1;
    ::close(fd);
    if (size < 0 || size != info.st_size) return unavailable();
    std::istringstream input(std::string(buffer, size));
    return decode(input);
}
} // namespace patchkit
