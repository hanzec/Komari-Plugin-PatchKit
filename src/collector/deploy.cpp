#include "deploy.hpp"
#include "embedded_hooks.hpp"

#include <algorithm>
#include <cerrno>
#include <charconv>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <poll.h>
#include <pwd.h>
#include <signal.h>
#include <string>
#include <string_view>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <utility>
#include <vector>

namespace patchkit {
namespace {

constexpr const char* agent_binary = "/opt/komari/patchkit-agent";
constexpr const char* base_dir = "/opt/komari/patchkit";
constexpr const char* run_dir = "/opt/komari/patchkit/run";
constexpr const char* sudoers_dir = "/etc/sudoers.d";

struct CommandResult {
    int status = 127;
    bool timed_out = false;
    std::string out, err;
};

std::string basename_of(std::string_view path) {
    const auto slash = path.find_last_of('/');
    return std::string(slash == std::string_view::npos ? path : path.substr(slash + 1));
}

std::string strip_trailing_newlines(std::string value) {
    while (!value.empty() && value.back() == '\n') value.pop_back();
    return value;
}

std::string clean_text(std::string_view text, std::size_t limit = 240) {
    std::string result;
    result.reserve(std::min(text.size(), limit));
    for (unsigned char c : text) {
        if (result.size() >= limit) break;
        if (c == '\r' || c == '\n' || c == '\t') c = ' ';
        if (c < 0x20 || c > 0x7e) continue;
        result.push_back(static_cast<char>(c));
    }
    while (!result.empty() && result.back() == ' ') result.pop_back();
    return result;
}

bool is_executable(const std::string& path) {
    struct stat info {};
    if (stat(path.c_str(), &info) != 0 || !S_ISREG(info.st_mode)) return false;
    return (info.st_mode & 0111) != 0 && access(path.c_str(), X_OK) == 0;
}

bool manager_available(const std::string& manager) {
    if (manager == "apt") return is_executable("/usr/bin/apt-get") || is_executable("/usr/bin/apt");
    if (manager == "dnf") return is_executable("/usr/bin/dnf5") || is_executable("/usr/bin/dnf");
    return false;
}

std::vector<std::string> available_managers() {
    std::vector<std::string> managers;
    if (manager_available("apt")) managers.push_back("apt");
    if (manager_available("dnf")) managers.push_back("dnf");
    return managers;
}

std::string helper_path(const std::string& manager) {
    return std::string(base_dir) + "/" + manager + "-maintenance";
}

std::string sudoers_path(const std::string& username, const std::string& manager) {
    return std::string(sudoers_dir) + "/komari-patchkit-" + username + "-" + manager;
}

const char* hook_source(const std::string& manager) {
    if (manager == "apt") return embedded::apt_hook;
    if (manager == "dnf") return embedded::dnf_hook;
    return nullptr;
}

bool write_all(int fd, std::string_view data) {
    std::size_t offset = 0;
    while (offset < data.size()) {
        const ssize_t written = write(fd, data.data() + offset, data.size() - offset);
        if (written < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        offset += static_cast<std::size_t>(written);
    }
    return true;
}

CommandResult run_command(const std::string& path, const std::vector<std::string>& arguments, int timeout_ms) {
    CommandResult result;
    int output_pipe[2] = {-1, -1};
    int error_pipe[2] = {-1, -1};
    if (pipe(output_pipe) != 0 || pipe(error_pipe) != 0) {
        result.err = std::strerror(errno);
        for (int fd : {output_pipe[0], output_pipe[1], error_pipe[0], error_pipe[1]}) {
            if (fd >= 0) close(fd);
        }
        return result;
    }
    for (int fd : {output_pipe[0], output_pipe[1], error_pipe[0], error_pipe[1]}) {
        fcntl(fd, F_SETFD, FD_CLOEXEC);
    }
    const pid_t pid = fork();
    if (pid < 0) {
        result.err = std::strerror(errno);
        for (int fd : {output_pipe[0], output_pipe[1], error_pipe[0], error_pipe[1]}) close(fd);
        return result;
    }
    if (pid == 0) {
        const int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            if (devnull > STDIN_FILENO) close(devnull);
        }
        dup2(output_pipe[1], STDOUT_FILENO);
        dup2(error_pipe[1], STDERR_FILENO);
        close(output_pipe[0]);
        close(output_pipe[1]);
        close(error_pipe[0]);
        close(error_pipe[1]);
        std::vector<std::string> values;
        values.push_back(path);
        values.insert(values.end(), arguments.begin(), arguments.end());
        std::vector<char*> argv;
        for (auto& value : values) argv.push_back(const_cast<char*>(value.c_str()));
        argv.push_back(nullptr);
        char path_env[] = "PATH=/usr/sbin:/usr/bin:/sbin:/bin";
        char locale_env[] = "LC_ALL=C";
        char* envp[] = {path_env, locale_env, nullptr};
        execve(path.c_str(), argv.data(), envp);
        const std::string message = path + ": " + std::strerror(errno) + "\n";
        (void)!write(STDERR_FILENO, message.data(), message.size());
        _exit(127);
    }
    close(output_pipe[1]);
    close(error_pipe[1]);
    fcntl(output_pipe[0], F_SETFL, O_NONBLOCK);
    fcntl(error_pipe[0], F_SETFL, O_NONBLOCK);
    bool out_open = true, err_open = true;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    constexpr std::size_t max_capture = 65536;
    const auto read_ready = [&](int fd, std::string& target, bool& open_flag) {
        char buffer[4096];
        while (true) {
            const ssize_t count = read(fd, buffer, sizeof buffer);
            if (count > 0) {
                if (target.size() < max_capture) {
                    target.append(buffer, std::min(static_cast<std::size_t>(count), max_capture - target.size()));
                }
                continue;
            }
            if (count == 0) {
                open_flag = false;
                close(fd);
                return;
            }
            if (errno == EINTR) continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK) return;
            open_flag = false;
            close(fd);
            return;
        }
    };
    while (out_open || err_open) {
        const auto now = std::chrono::steady_clock::now();
        if (now >= deadline) {
            result.timed_out = true;
            break;
        }
        const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
        struct pollfd fds[2];
        int count = 0;
        int out_index = -1, err_index = -1;
        if (out_open) {
            fds[count] = {output_pipe[0], POLLIN, 0};
            out_index = count++;
        }
        if (err_open) {
            fds[count] = {error_pipe[0], POLLIN, 0};
            err_index = count++;
        }
        const int ready = poll(fds, count, static_cast<int>(std::min<long long>(remaining, 100)));
        if (ready < 0) {
            if (errno == EINTR) continue;
            result.timed_out = true;
            break;
        }
        if (out_index >= 0 && (fds[out_index].revents & (POLLIN | POLLHUP | POLLERR))) {
            read_ready(output_pipe[0], result.out, out_open);
        }
        if (err_index >= 0 && (fds[err_index].revents & (POLLIN | POLLHUP | POLLERR))) {
            read_ready(error_pipe[0], result.err, err_open);
        }
    }
    if (out_open) close(output_pipe[0]);
    if (err_open) close(error_pipe[0]);
    int status = 0;
    if (result.timed_out) {
        kill(pid, SIGKILL);
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
        result.status = 124;
        return result;
    }
    while (true) {
        const pid_t waited = waitpid(pid, &status, WNOHANG);
        if (waited == pid) break;
        if (waited < 0 && errno != EINTR) {
            result.status = 127;
            return result;
        }
        if (std::chrono::steady_clock::now() >= deadline) {
            kill(pid, SIGKILL);
            while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
            result.timed_out = true;
            result.status = 124;
            return result;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    if (WIFEXITED(status)) result.status = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) result.status = 128 + WTERMSIG(status);
    else result.status = 127;
    return result;
}

bool write_atomic(const std::string& directory, const std::string& target, std::string_view content, mode_t mode,
                  std::string& error) {
    std::string pattern = directory + "/." + basename_of(target) + ".XXXXXX";
    std::vector<char> buffer(pattern.begin(), pattern.end());
    buffer.push_back('\0');
    const int fd = mkstemp(buffer.data());
    if (fd < 0) {
        error = "cannot create temporary file in " + directory + ": " + std::strerror(errno);
        return false;
    }
    const std::string temp(buffer.data());
    const auto cleanup = [&](const std::string& message) {
        close(fd);
        unlink(temp.c_str());
        error = message;
        return false;
    };
    if (!write_all(fd, content)) return cleanup("cannot write " + temp + ": " + std::strerror(errno));
    if (fchmod(fd, mode) != 0) return cleanup("cannot set permissions on " + temp + ": " + std::strerror(errno));
    if (fchown(fd, 0, 0) != 0) return cleanup("cannot set owner on " + temp + ": " + std::strerror(errno));
    if (close(fd) != 0) {
        const int failure = errno;
        unlink(temp.c_str());
        error = "cannot close " + temp + ": " + std::strerror(failure);
        return false;
    }
    if (rename(temp.c_str(), target.c_str()) != 0) {
        const int failure = errno;
        unlink(temp.c_str());
        error = "cannot install " + target + ": " + std::strerror(failure);
        return false;
    }
    return true;
}

bool ensure_opt_parent(const std::string& path, std::string& error) {
    struct stat info {};
    if (lstat(path.c_str(), &info) == 0) {
        if (S_ISLNK(info.st_mode)) {
            error = "symlink not allowed: " + path;
            return false;
        }
        if (!S_ISDIR(info.st_mode)) {
            error = "not a directory: " + path;
            return false;
        }
        if (info.st_uid != 0) {
            error = "directory is not owned by root: " + path;
            return false;
        }
        if ((info.st_mode & 022) != 0) {
            error = "directory is group or other writable: " + path;
            return false;
        }
        return true;
    }
    if (errno != ENOENT) {
        error = "cannot stat " + path + ": " + std::strerror(errno);
        return false;
    }
    if (mkdir(path.c_str(), 0755) != 0) {
        error = "cannot create " + path + ": " + std::strerror(errno);
        return false;
    }
    if (chmod(path.c_str(), 0755) != 0) {
        error = "cannot set permissions on " + path + ": " + std::strerror(errno);
        return false;
    }
    return true;
}

// /opt/komari may belong to root or to the target Agent account. Existing
// directories are never chowned or chmodded; missing ones are created 0755.
bool ensure_komari_parent(const std::string& path, uid_t agent_uid, std::string& error) {
    struct stat info {};
    if (lstat(path.c_str(), &info) == 0) {
        if (S_ISLNK(info.st_mode)) {
            error = "symlink not allowed: " + path;
            return false;
        }
        if (!S_ISDIR(info.st_mode)) {
            error = "not a directory: " + path;
            return false;
        }
        if (info.st_uid != 0 && info.st_uid != agent_uid) {
            error = "directory is not owned by root or the Agent account: " + path;
            return false;
        }
        if ((info.st_mode & 022) != 0) {
            error = "directory is group or other writable: " + path;
            return false;
        }
        return true;
    }
    if (errno != ENOENT) {
        error = "cannot stat " + path + ": " + std::strerror(errno);
        return false;
    }
    if (mkdir(path.c_str(), 0755) != 0) {
        error = "cannot create " + path + ": " + std::strerror(errno);
        return false;
    }
    if (chmod(path.c_str(), 0755) != 0) {
        error = "cannot set permissions on " + path + ": " + std::strerror(errno);
        return false;
    }
    return true;
}

bool ensure_hook_dir(const std::string& path, std::string& error) {
    struct stat info {};
    if (lstat(path.c_str(), &info) == 0) {
        if (S_ISLNK(info.st_mode)) {
            error = "symlink not allowed: " + path;
            return false;
        }
        if (!S_ISDIR(info.st_mode)) {
            error = "not a directory: " + path;
            return false;
        }
        if (info.st_uid != 0 || info.st_gid != 0) {
            if (chown(path.c_str(), 0, 0) != 0) {
                error = "cannot set root ownership on " + path + ": " + std::strerror(errno);
                return false;
            }
        }
        if (chmod(path.c_str(), 0755) != 0) {
            error = "cannot set permissions on " + path + ": " + std::strerror(errno);
            return false;
        }
        return true;
    }
    if (errno != ENOENT) {
        error = "cannot stat " + path + ": " + std::strerror(errno);
        return false;
    }
    if (mkdir(path.c_str(), 0755) != 0) {
        error = "cannot create " + path + ": " + std::strerror(errno);
        return false;
    }
    if (chown(path.c_str(), 0, 0) != 0) {
        error = "cannot set root ownership on " + path + ": " + std::strerror(errno);
        return false;
    }
    if (chmod(path.c_str(), 0755) != 0) {
        error = "cannot set permissions on " + path + ": " + std::strerror(errno);
        return false;
    }
    return true;
}

bool ensure_root_layout(uid_t agent_uid, std::string& error) {
    if (!ensure_opt_parent("/opt", error)) return false;
    if (!ensure_komari_parent("/opt/komari", agent_uid, error)) return false;
    if (!ensure_hook_dir(base_dir, error)) return false;
    if (!ensure_hook_dir(run_dir, error)) return false;
    return true;
}

std::string find_visudo() {
    if (is_executable("/usr/sbin/visudo")) return "/usr/sbin/visudo";
    if (is_executable("/usr/bin/visudo")) return "/usr/bin/visudo";
    return {};
}

bool validate_sudoers_dir(std::string& error) {
    struct stat info {};
    if (lstat(sudoers_dir, &info) != 0) {
        error = std::string(sudoers_dir) + " is missing or cannot be inspected";
        return false;
    }
    if (S_ISLNK(info.st_mode)) {
        error = std::string("symlink not allowed: ") + sudoers_dir;
        return false;
    }
    if (!S_ISDIR(info.st_mode)) {
        error = std::string("not a directory: ") + sudoers_dir;
        return false;
    }
    if (info.st_uid != 0) {
        error = std::string("/etc/sudoers.d is not owned by root");
        return false;
    }
    if ((info.st_mode & 022) != 0) {
        error = "/etc/sudoers.d is group or other writable";
        return false;
    }
    return true;
}

bool valid_username(const std::string& username) {
    if (username.empty() || username.size() > 64 || username.front() == '-') return false;
    for (char c : username) {
        const bool allowed = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                             c == '_' || c == '.' || c == '-';
        if (!allowed) return false;
    }
    return true;
}

std::string sudoers_content(const std::string& username, const std::string& manager) {
    const std::string helper = helper_path(manager);
    std::string content;
    for (const char* action : {"update", "upgrade", "upgrade-package"}) {
        content += username + " ALL=(root) NOPASSWD: NOSETENV: " + helper + " " + action + "\n";
    }
    return content;
}

bool write_sudoers(const std::string& username, const std::string& manager, const std::string& visudo,
                   std::string& error) {
    const std::string target = sudoers_path(username, manager);
    const std::string content = sudoers_content(username, manager);
    std::string pattern = std::string(sudoers_dir) + "/.komari-patchkit-" + username + "-" + manager + ".XXXXXX";
    std::vector<char> buffer(pattern.begin(), pattern.end());
    buffer.push_back('\0');
    const int fd = mkstemp(buffer.data());
    if (fd < 0) {
        error = "cannot create temporary sudoers file: " + std::string(std::strerror(errno));
        return false;
    }
    const std::string temp(buffer.data());
    const auto cleanup = [&](const std::string& message) {
        close(fd);
        unlink(temp.c_str());
        error = message;
        return false;
    };
    if (!write_all(fd, content)) return cleanup("cannot write temporary sudoers file: " + std::string(std::strerror(errno)));
    if (fchmod(fd, 0440) != 0) return cleanup("cannot set permissions on temporary sudoers file: " + std::string(std::strerror(errno)));
    if (fchown(fd, 0, 0) != 0) return cleanup("cannot set owner on temporary sudoers file: " + std::string(std::strerror(errno)));
    if (close(fd) != 0) {
        const int failure = errno;
        unlink(temp.c_str());
        error = "cannot close temporary sudoers file: " + std::string(std::strerror(failure));
        return false;
    }
    const CommandResult checked = run_command(visudo, {"-cf", temp}, 10000);
    if (checked.timed_out || checked.status != 0) {
        std::string detail = strip_trailing_newlines(checked.err + " " + checked.out);
        detail = clean_text(detail);
        unlink(temp.c_str());
        error = "visudo rejected sudoers for " + manager;
        if (checked.timed_out) error += " (timed out)";
        else error += " (exit " + std::to_string(checked.status) + ")";
        if (!detail.empty()) error += ": " + detail;
        return false;
    }
    if (rename(temp.c_str(), target.c_str()) != 0) {
        const int failure = errno;
        unlink(temp.c_str());
        error = "cannot install " + target + ": " + std::strerror(failure);
        return false;
    }
    return true;
}

struct DeployOptions {
    bool uid_set = false;
    uid_t uid = 0;
    bool apt = false;
    bool dnf = false;
};

bool parse_deploy_options(int argc, char** argv, DeployOptions& options, std::string& error) {
    for (int i = 2; i < argc; ++i) {
        const std::string_view argument(argv[i]);
        if (argument == "--uid" || argument.rfind("--uid=", 0) == 0) {
            if (options.uid_set) {
                error = "--uid may only be specified once";
                return false;
            }
            std::string value;
            if (argument == "--uid") {
                if (i + 1 >= argc) {
                    error = "missing value for --uid";
                    return false;
                }
                value = argv[++i];
            } else {
                value = std::string(argument.substr(6));
            }
            if (value.empty()) {
                error = "invalid --uid value";
                return false;
            }
            unsigned long long parsed = 0;
            const auto end = value.data() + value.size();
            const auto result = std::from_chars(value.data(), end, parsed);
            if (result.ec != std::errc{} || result.ptr != end ||
                parsed > static_cast<unsigned long long>(std::numeric_limits<uid_t>::max())) {
                error = "invalid --uid value";
                return false;
            }
            options.uid = static_cast<uid_t>(parsed);
            options.uid_set = true;
        } else if (argument == "apt") {
            options.apt = true;
        } else if (argument == "dnf" || argument == "dnf5") {
            options.dnf = true;
        } else {
            error = "unknown deploy argument: " + clean_text(argument, 80);
            return false;
        }
    }
    return true;
}

bool resolve_target_uid(const DeployOptions& options, uid_t& uid, std::string& error) {
    if (options.uid_set) {
        uid = options.uid;
        return true;
    }
    struct stat info {};
    if (stat(agent_binary, &info) != 0) {
        error = std::string("cannot stat ") + agent_binary + ": " + std::strerror(errno);
        return false;
    }
    uid = info.st_uid;
    return true;
}

bool resolve_username(uid_t uid, std::string& username, std::string& error) {
    const struct passwd* entry = getpwuid(uid);
    if (!entry || !entry->pw_name || !*entry->pw_name) {
        error = "cannot resolve uid " + std::to_string(uid) + " to a user account";
        return false;
    }
    username = entry->pw_name;
    if (!valid_username(username)) {
        error = "refusing unsafe account name for uid " + std::to_string(uid);
        return false;
    }
    return true;
}

} // namespace

std::string detect_manager() {
    const auto managers = available_managers();
    return managers.empty() ? std::string{} : managers.front();
}

bool ensure_root_hooks(const std::string& manager, std::string& error) {
    if (geteuid() != 0) {
        error = "root privileges are required to install maintenance hooks";
        return false;
    }
    if (manager != "apt" && manager != "dnf") {
        error = "unknown package manager";
        return false;
    }
    uid_t agent_uid = 0;
    struct stat info {};
    if (stat(agent_binary, &info) == 0) {
        agent_uid = info.st_uid;
    } else if (lstat("/opt/komari", &info) == 0) {
        agent_uid = info.st_uid;
    }
    if (!ensure_root_layout(agent_uid, error)) return false;
    const char* source = hook_source(manager);
    if (!source) {
        error = "maintenance hook is not embedded in this build";
        return false;
    }
    return write_atomic(base_dir, helper_path(manager), source, 0755, error);
}

int run_deploy(int argc, char** argv) {
    umask(077);
    if (geteuid() != 0) {
        std::fputs("PatchKit: deploy must be run as root (sudo /opt/komari/patchkit-agent deploy)\n", stderr);
        return 1;
    }
    DeployOptions options;
    std::string error;
    if (!parse_deploy_options(argc, argv, options, error)) {
        std::fprintf(stderr, "PatchKit: %s\nUsage: patchkit-agent deploy [--uid UID] [apt|dnf]...\n", error.c_str());
        return 1;
    }
    uid_t target_uid = 0;
    if (!resolve_target_uid(options, target_uid, error)) {
        std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
        return 1;
    }
    if (target_uid == 0) {
        std::fputs("PatchKit: target uid is 0 (root); no maintenance hooks needed\n", stdout);
        return 0;
    }
    std::string username;
    if (!resolve_username(target_uid, username, error)) {
        std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
        return 1;
    }
    std::vector<std::string> managers;
    if (options.apt) managers.push_back("apt");
    if (options.dnf) managers.push_back("dnf");
    if (managers.empty()) {
        managers = available_managers();
    }
    if (managers.empty()) {
        std::fputs("PatchKit: no supported package manager found (apt-get, dnf5, dnf)\n", stderr);
        return 1;
    }
    const std::string visudo = find_visudo();
    if (visudo.empty()) {
        std::fputs("PatchKit: visudo is not available; cannot validate sudoers rules\n", stderr);
        return 1;
    }
    if (!validate_sudoers_dir(error)) {
        std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
        return 1;
    }
    if (!ensure_root_layout(target_uid, error)) {
        std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
        return 1;
    }
    for (const auto& manager : managers) {
        const char* source = hook_source(manager);
        if (!source) {
            std::fprintf(stderr, "PatchKit: maintenance hook for %s is not embedded in this build\n", manager.c_str());
            return 1;
        }
        if (!write_atomic(base_dir, helper_path(manager), source, 0755, error)) {
            std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
            return 1;
        }
    }
    for (const auto& manager : managers) {
        if (!write_sudoers(username, manager, visudo, error)) {
            std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
            return 1;
        }
    }
    for (const auto& manager : managers) {
        std::printf("PatchKit: installed %s maintenance hook: %s (sudoers: %s)\n", manager.c_str(),
                    helper_path(manager).c_str(), sudoers_path(username, manager).c_str());
    }
    return 0;
}

} // namespace patchkit
