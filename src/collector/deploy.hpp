#pragma once
#include <string>
#include <string_view>

namespace patchkit {

// Installs the root-owned maintenance hooks and sudoers rules for the Agent
// account. Only root may run deploy; hooks are embedded from scripts/*.sh.
int run_deploy(int argc, char** argv);

// Shared package-manager detection for deploy and maintenance commands:
// returns "apt" (when apt-get/apt is available), "dnf" (dnf5/dnf) or empty.
std::string detect_manager();

// Root maintenance path: ensure the hook directory/run directory and the
// selected helper are installed with root ownership. No sudoers changes.
bool ensure_root_hooks(const std::string& manager, std::string& error);

} // namespace patchkit
