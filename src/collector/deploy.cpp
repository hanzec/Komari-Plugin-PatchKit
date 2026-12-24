#include "deploy.hpp"
#include "embedded_hooks.hpp"

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <pwd.h>
#include <string>
#include <string_view>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

namespace patchkit {
namespace {

constexpr const char* agent_binary = "/opt/komari/patchkit-agent";
constexpr const char* apt_helper = "/opt/komari/patchkit/apt-maintenance";
constexpr const char* dnf_helper = "/opt/komari/patchkit/dnf-maintenance";
constexpr const char* sudoers_dir = "/etc/sudoers.d";

enum class DirKind { RootParent, AgentParent, HookDir };

std::string join_error(const std::string& prefix, const std::string& path, const std::string& detail) {
    return prefix + path + detail;
}

bool is_executable(const char* path) {
    struct stat info {};
    return stat(path, &info) == 0 && S_ISREG(info.st_mode) && access(path, X_OK) == 0;
}

bool write_all(int fd, std::string_view data) {
    std::size_t offset = 0;
    while (offset < data.size()) {
        const ssize_t written = write(fd, data.data() + offset, data.size() - offset);
        if (written <= 0) {
            if (written < 0 && errno == EINTR) continue;
            return false;
        }
        offset += static_cast<std::size_t>(written);
    }
    return true;
}

// Runs visudo with stdout/stderr captured in a temporary file. The file is
// removed before returning; the caller only receives a bounded status text.
bool run_visudo(const char* visudo, const std::string& file, std::string& detail) {
    char capture[] = "/tmp/patchkit-visudo.XXXXXX";
    const int capture_fd = mkstemp(capture);
    if (capture_fd < 0) {
        detail = "cannot create visudo capture";
        return false;
    }
    fchmod(capture_fd, 0600);
    const pid_t pid = fork();
    if (pid < 0) {
        detail = "cannot start visudo";
        close(capture_fd);
        unlink(capture);
        return false;
    }
    if (pid == 0) {
        const int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            if (devnull > STDIN_FILENO) close(devnull);
        }
        dup2(capture_fd, STDOUT_FILENO);
        dup2(capture_fd, STDERR_FILENO);
        close(capture_fd);
        char* args[] = {const_cast<char*>(visudo), const_cast<char*>("-cf"),
                        const_cast<char*>(file.c_str()), nullptr};
        char path_env[] = "PATH=/usr/sbin:/usr/bin:/sbin:/bin";
        char locale_env[] = "LC_ALL=C";
        char* env[] = {path_env, locale_env, nullptr};
        execve(visudo, args, env);
        const char message[] = "cannot execute visudo\n";
        (void)!write(STDERR_FILENO, message, sizeof message - 1);
        _exit(127);
    }
    close(capture_fd);
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) {
            unlink(capture);
            detail = "cannot wait for visudo";
            return false;
        }
    }
    const int read_fd = open(capture, O_RDONLY);
    if (read_fd >= 0) {
        char buffer[512];
        ssize_t count = 0;
        while (detail.size() < 1200 && (count = read(read_fd, buffer, sizeof buffer)) > 0) {
            detail.append(buffer, static_cast<std::size_t>(count));
        }
        close(read_fd);
    }
    unlink(capture);
    if (WIFEXITED(status) && WEXITSTATUS(status) == 0) return true;
    detail += " (exit " + std::to_string(WIFEXITED(status) ? WEXITSTATUS(status) : -1) + ")";
    return false;
}

// Atomically installs one root-owned file. When visudo is non-empty, the
// temporary file is validated first and only then renamed into place.
bool install_file(const std::string& target, std::string_view content, mode_t mode, const char* visudo,
                  const char* label, std::string& error) {
    const auto slash = target.find_last_of('/');
    const std::string directory = target.substr(0, slash);
    const std::string base = target.substr(slash + 1);
    std::string temp = directory + "/." + base + ".XXXXXX";
    const int fd = mkstemp(temp.data());
    if (fd < 0) {
        error = "cannot create temporary file";
        return false;
    }
    const auto discard = [&](const std::string& message) {
        close(fd);
        unlink(temp.c_str());
        error = message;
        return false;
    };
    if (!write_all(fd, content)) {
        return discard("cannot write temporary file");
    }
    if (fchmod(fd, mode) != 0) {
        return discard("cannot set temporary file permissions");
    }
    if (fchown(fd, 0, 0) != 0) {
        return discard("cannot set temporary file owner");
    }
    close(fd);
    if (visudo) {
        std::string detail;
        if (!run_visudo(visudo, temp, detail)) {
            unlink(temp.c_str());
            error = std::string("visudo rejected sudoers for ") + label + ": " + sanitize_text(detail);
            return false;
        }
    }
    if (rename(temp.c_str(), target.c_str()) != 0) {
        const int failure = errno;
        unlink(temp.c_str());
        error = join_error("cannot install ", target, ": " + std::string(std::strerror(failure)));
        return false;
    }
    return true;
}

bool ensure_directory(const char* path, DirKind kind, uid_t agent_uid, std::string& error) {
    struct stat info {};
    if (lstat(path, &info) == 0) {
        if (S_ISLNK(info.st_mode)) {
            error = std::string("symlink not allowed: ") + path;
            return false;
        }
        if (!S_ISDIR(info.st_mode)) {
            error = std::string("not a directory: ") + path;
            return false;
        }
        if (kind == DirKind::HookDir) {
            if (chown(path, 0, 0) != 0) {
                error = "cannot secure hook directory ownership";
                return false;
            }
            if (chmod(path, 0755) != 0) {
                error = "cannot secure hook directory permissions";
                return false;
            }
            return true;
        }
        const bool owner_ok = info.st_uid == 0 || (kind == DirKind::AgentParent && info.st_uid == agent_uid);
        if (!owner_ok) {
            error = std::string("directory is not owned by root or the Agent account: ") + path;
            return false;
        }
        if ((info.st_mode & 022) != 0) {
            error = std::string("directory is group or other writable: ") + path;
            return false;
        }
        return true;
    }
    if (mkdir(path, 0755) != 0) {
        error = "cannot create deployment directory";
        return false;
    }
    if (chmod(path, 0755) != 0) {
        error = "cannot secure deployment directory permissions";
        return false;
    }
    return true;
}

bool ensure_root_layout(uid_t agent_uid, std::string& error) {
    if (!ensure_directory("/opt", DirKind::RootParent, agent_uid, error)) return false;
    if (!ensure_directory("/opt/komari", DirKind::AgentParent, agent_uid, error)) return false;
    if (!ensure_directory("/opt/komari/patchkit", DirKind::HookDir, agent_uid, error)) return false;
    return ensure_directory("/opt/komari/patchkit/run", DirKind::HookDir, agent_uid, error);
}

const char* find_visudo() {
    if (is_executable("/usr/sbin/visudo")) return "/usr/sbin/visudo";
    if (is_executable("/usr/bin/visudo")) return "/usr/bin/visudo";
    return nullptr;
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
        error = "/etc/sudoers.d is not owned by root";
        return false;
    }
    if ((info.st_mode & 022) != 0) {
        error = "/etc/sudoers.d is group or other writable";
        return false;
    }
    return true;
}

std::string sudoers_content(const std::string& username, Manager manager) {
    const std::string helper = helper_path(manager);
    std::string content;
    for (const char* action : {"update", "upgrade", "upgrade-package"}) {
        content += username + " ALL=(root) NOPASSWD: NOSETENV: " + helper + " " + action + "\n";
    }
    return content;
}

struct DeployOptions {
    bool uid_set = false;
    uid_t uid = 0;
    bool apt = false;
    bool dnf = false;
};

bool parse_deploy_options(int argc, char** argv, DeployOptions& options, std::string& error) {
    for (int i = 2; i < argc; ++i) {
        const char* argument = argv[i];
        if (std::strcmp(argument, "--uid") == 0 || std::strncmp(argument, "--uid=", 6) == 0) {
            if (options.uid_set) {
                error = "--uid may only be specified once";
                return false;
            }
            const char* value = argument + 6;
            if (argument[5] != '=') {
                if (i + 1 >= argc) {
                    error = "missing value for --uid";
                    return false;
                }
                value = argv[++i];
            }
            if (!*value) {
                error = "invalid --uid value";
                return false;
            }
            unsigned long long parsed = 0;
            for (const char* cursor = value; *cursor; ++cursor) {
                const unsigned digit = static_cast<unsigned>(*cursor - '0');
                if (*cursor < '0' || *cursor > '9' ||
                    parsed > (std::numeric_limits<uid_t>::max() - digit) / 10) {
                    error = "invalid --uid value";
                    return false;
                }
                parsed = parsed * 10 + digit;
            }
            options.uid = static_cast<uid_t>(parsed);
            options.uid_set = true;
        } else if (std::strcmp(argument, "apt") == 0) {
            options.apt = true;
        } else if (std::strcmp(argument, "dnf") == 0 || std::strcmp(argument, "dnf5") == 0) {
            options.dnf = true;
        } else {
            error = "unknown deploy argument: " + sanitize_text(argument, 80);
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
        error = join_error("cannot stat ", agent_binary, ": " + std::string(std::strerror(errno)));
        return false;
    }
    uid = info.st_uid;
    return true;
}

bool resolve_account(uid_t uid, std::string& username, std::string& error) {
    const struct passwd* entry = getpwuid(uid);
    if (!entry || !entry->pw_name || !valid_account_name(entry->pw_name)) {
        error = "cannot resolve uid " + std::to_string(uid) + " to a safe user account";
        return false;
    }
    username = entry->pw_name;
    return true;
}

} // namespace

const char* manager_name(Manager manager) {
    return manager == Manager::Apt ? "apt" : "dnf";
}

const char* helper_path(Manager manager) {
    return manager == Manager::Apt ? apt_helper : dnf_helper;
}

bool manager_available(Manager manager) {
    if (manager == Manager::Apt) return is_executable("/usr/bin/apt-get") || is_executable("/usr/bin/apt");
    return is_executable("/usr/bin/dnf5") || is_executable("/usr/bin/dnf");
}

bool detect_manager(Manager& manager) {
    if (manager_available(Manager::Apt)) {
        manager = Manager::Apt;
        return true;
    }
    if (manager_available(Manager::Dnf)) {
        manager = Manager::Dnf;
        return true;
    }
    return false;
}

bool valid_account_name(const char* name) {
    if (!name || !*name || name[0] == '-') return false;
    const std::size_t length = std::strlen(name);
    if (length > 64) return false;
    for (std::size_t i = 0; i < length; ++i) {
        const char c = name[i];
        const bool allowed = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                             c == '_' || c == '.' || c == '-';
        if (!allowed) return false;
    }
    return true;
}

std::string sanitize_text(std::string_view text, std::size_t limit) {
    std::string result;
    for (unsigned char c : text) {
        if (result.size() >= limit) break;
        if (c == '\r' || c == '\n' || c == '\t') c = ' ';
        if (c >= 0x20 && c <= 0x7e) result.push_back(static_cast<char>(c));
    }
    while (!result.empty() && result.back() == ' ') result.pop_back();
    return result;
}

bool ensure_root_hooks(Manager manager, std::string& error) {
    uid_t agent_uid = 0;
    struct stat info {};
    if (stat(agent_binary, &info) == 0) {
        agent_uid = info.st_uid;
    } else if (lstat("/opt/komari", &info) == 0) {
        agent_uid = info.st_uid;
    }
    if (!ensure_root_layout(agent_uid, error)) return false;
    const char* hook = manager == Manager::Apt ? embedded::apt_hook : embedded::dnf_hook;
    return install_file(helper_path(manager), hook, 0755, nullptr, nullptr, error);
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
    if (!resolve_account(target_uid, username, error)) {
        std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
        return 1;
    }
    bool install_apt = options.apt;
    bool install_dnf = options.dnf;
    if (!install_apt && !install_dnf) {
        install_apt = manager_available(Manager::Apt);
        install_dnf = manager_available(Manager::Dnf);
    }
    if (!install_apt && !install_dnf) {
        std::fputs("PatchKit: no supported package manager found (apt-get, dnf5, dnf)\n", stderr);
        return 1;
    }
    const char* visudo = find_visudo();
    if (!visudo) {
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
    const Manager managers[2] = {Manager::Apt, Manager::Dnf};
    const bool selected[2] = {install_apt, install_dnf};
    for (int i = 0; i < 2; ++i) {
        if (!selected[i]) continue;
        const char* hook = i == 0 ? embedded::apt_hook : embedded::dnf_hook;
        if (!install_file(helper_path(managers[i]), hook, 0755, nullptr, nullptr, error)) {
            std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
            return 1;
        }
    }
    for (int i = 0; i < 2; ++i) {
        if (!selected[i]) continue;
        const std::string target = std::string(sudoers_dir) + "/komari-patchkit-" + username + "-" +
                                   manager_name(managers[i]);
        if (!install_file(target, sudoers_content(username, managers[i]), 0440, visudo,
                          manager_name(managers[i]), error)) {
            std::fprintf(stderr, "PatchKit: %s\n", error.c_str());
            return 1;
        }
    }
    for (int i = 0; i < 2; ++i) {
        if (!selected[i]) continue;
        std::printf("PatchKit: installed %s maintenance hook: %s (sudoers: %s/komari-patchkit-%s-%s)\n",
                    manager_name(managers[i]), helper_path(managers[i]), sudoers_dir, username.c_str(),
                    manager_name(managers[i]));
    }
    return 0;
}

} // namespace patchkit
