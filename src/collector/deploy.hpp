#pragma once
#include <string>
#include <string_view>

namespace patchkit {

enum class Manager { Apt, Dnf };

// Installs the root-owned maintenance hooks and sudoers rules for the Agent
// account. Only root may run deploy; hooks are embedded from scripts/*.sh.
int run_deploy(int argc, char** argv);

// Shared package-manager detection for deploy and maintenance commands.
bool detect_manager(Manager& manager);
const char* manager_name(Manager manager);
const char* helper_path(Manager manager);
bool manager_available(Manager manager);

// Root maintenance path: ensure the hook directory/run directory and the
// selected helper are installed with root ownership. No sudoers changes.
bool ensure_root_hooks(Manager manager, std::string& error);

// Account names embedded in sudoers rules are restricted to this safe set.
bool valid_account_name(const char* name);
std::string sanitize_text(std::string_view text, std::size_t limit = 240);

} // namespace patchkit
