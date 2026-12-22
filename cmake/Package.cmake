cmake_minimum_required(VERSION 3.25)
if(NOT ARCH MATCHES "^(x86_64|amd64|AMD64)$")
    message(FATAL_ERROR "The release currently targets Linux amd64 only")
endif()
file(COPY_FILE "${COLLECTOR}" "${DIST}/patchkit-linux-amd64" ONLY_IF_DIFFERENT)
file(CHMOD "${DIST}/patchkit-linux-amd64" PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE
     GROUP_READ GROUP_EXECUTE WORLD_READ WORLD_EXECUTE)
file(COPY_FILE "${SHARE}/packagekit-glib2/packagekit-source.tar.gz"
               "${DIST}/packagekit-source.tar.gz" ONLY_IF_DIFFERENT)
set(notices "Komari PatchKit ${VERSION}\nPackageKit client source: packagekit-source.tar.gz\n")
string(APPEND notices "Rebuild: https://github.com/hanzec/Komari-Plugin-PatchKit/tree/v${VERSION}\n")
string(APPEND notices "Alpine Linux 3.22 static runtime and libraries (x86_64)\n"
    "Source recipes: https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.22-stable/main\n"
    "Source archives: https://distfiles.alpinelinux.org/distfiles/v3.22/\n"
    "GLib (GIO, GObject, GModule), gettext (libintl), util-linux (libmount, libblkid)\n"
    "See the LGPL-2.1 text included with packagekit-glib2 below.\n")
if(EXISTS /etc/alpine-release)
    execute_process(COMMAND apk info --no-network -v OUTPUT_VARIABLE packages
                    ERROR_QUIET COMMAND_ERROR_IS_FATAL ANY)
    string(REGEX MATCHALL "(musl-dev|libstdc[+][+]-dev|glib-static|libffi-dev|pcre2-static|libeconf-dev|util-linux-static|gettext-static|zlib-static)-[0-9][^\n]*" components "${packages}")
    list(JOIN components "\n" installed)
    string(APPEND notices "${installed}\n")
endif()
file(READ "${CMAKE_CURRENT_LIST_DIR}/licenses/static-runtime.txt" runtime)
string(APPEND notices "\n${runtime}\n")
foreach(port IN ITEMS cli11 fmt nlohmann-json spdlog packagekit-glib2)
    file(READ "${SHARE}/${port}/copyright" license)
    string(APPEND notices "\n--- ${port} ---\n${license}\n")
endforeach()
file(WRITE "${DIST}/THIRD-PARTY-NOTICES.txt" "${notices}")
set(assets komari-plugin-patchkit.zip patchkit-linux-amd64 packagekit-source.tar.gz THIRD-PARTY-NOTICES.txt)
foreach(script IN ITEMS patchkit-worker-setup.sh patchkit-apt-policy.sh patchkit-permissions.sh)
    file(COPY_FILE "${SCRIPTS}/${script}" "${DIST}/${script}" ONLY_IF_DIFFERENT)
    list(APPEND assets "${script}")
endforeach()
list(JOIN assets "\", \"" list)
file(WRITE "${DIST}/release.json"
"{
  \"version\": \"${VERSION}\",
  \"collector\": {\"platform\": \"linux-amd64\", \"libc\": \"musl\", \"linkage\": \"static\"},
  \"protocol\": {\"min\": 1, \"max\": 2, \"collector\": 2},
  \"actions\": [\"doctor\", \"scan\"],
  \"local_maintenance\": [\"update\", \"upgrade\", \"update <package>\", \"status\"],
  \"assets\": [\"${list}\"]
}
")
set(sums "")
foreach(name IN ITEMS ${assets} release.json)
    file(SHA256 "${DIST}/${name}" sha)
    string(APPEND sums "${sha}  ${name}\n")
endforeach()
file(WRITE "${DIST}/SHA256SUMS" "${sums}")
message(STATUS "Release ${VERSION} in ${DIST}\n${sums}")
