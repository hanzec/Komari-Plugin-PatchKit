find_package(CLI11 CONFIG REQUIRED)
find_package(spdlog CONFIG REQUIRED)
find_package(nlohmann_json CONFIG REQUIRED)
find_package(Threads REQUIRED)
find_package(PkgConfig REQUIRED)
if(PATCHKIT_STATIC_MUSL)
    execute_process(COMMAND "${CMAKE_CXX_COMPILER}" -dumpmachine
                    OUTPUT_VARIABLE target_triplet OUTPUT_STRIP_TRAILING_WHITESPACE)
    if(NOT target_triplet MATCHES "linux-musl")
        message(FATAL_ERROR "The release preset requires a musl toolchain. Run cmake -P cmake/Build.cmake for an isolated Alpine build.")
    endif()
    # Alpine's libmount.a also uses libeconf, omitted from its .pc file.
    pkg_check_modules(GLIB REQUIRED gio-unix-2.0 libeconf)
    # PkgConfig's imported target prefers .so files. Use the static dependency
    # closure and rescan the archives for GLib's circular references.
    add_library(glib_static INTERFACE)
    target_include_directories(glib_static SYSTEM INTERFACE ${GLIB_STATIC_INCLUDE_DIRS})
    target_compile_options(glib_static INTERFACE ${GLIB_STATIC_CFLAGS_OTHER})
    target_link_directories(glib_static INTERFACE ${GLIB_STATIC_LIBRARY_DIRS})
    target_link_options(glib_static INTERFACE ${GLIB_STATIC_LDFLAGS_OTHER})
    target_link_libraries(glib_static INTERFACE -Wl,--start-group ${GLIB_STATIC_LIBRARIES} -Wl,--end-group)
    set(glib_target glib_static)
else()
    pkg_check_modules(GLIB REQUIRED IMPORTED_TARGET gio-unix-2.0)
    set(glib_target PkgConfig::GLIB)
endif()

# Require our static client even when the build host has a system .so.
set(pk_root "${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}")
find_file(PK_ARCHIVE libpackagekit-glib2.a PATHS "${pk_root}/lib" NO_DEFAULT_PATH REQUIRED)
add_library(PackageKit::Client STATIC IMPORTED)
set_target_properties(PackageKit::Client PROPERTIES
    IMPORTED_LOCATION "${PK_ARCHIVE}"
    INTERFACE_INCLUDE_DIRECTORIES "${pk_root}/include"
    INTERFACE_LINK_LIBRARIES "${glib_target}")

add_library(patchkit_protocol STATIC protocol.cpp)
target_compile_features(patchkit_protocol PUBLIC cxx_std_17)
target_compile_definitions(patchkit_protocol PUBLIC PATCHKIT_VERSION="${PROJECT_VERSION}")
target_include_directories(patchkit_protocol PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")
target_link_libraries(patchkit_protocol PUBLIC nlohmann_json::nlohmann_json)

add_library(patchkit_backend STATIC backend.cpp)
target_link_libraries(patchkit_backend PUBLIC patchkit_protocol PackageKit::Client)

# Embed the root maintenance hooks and their shared shell libraries at build
# time. The generated header is rebuilt whenever a hook or library changes.
set(PATCHKIT_SCRIPTS_DIR "${PROJECT_SOURCE_DIR}/scripts")
set(PATCHKIT_HOOK_HEADER "${CMAKE_CURRENT_BINARY_DIR}/embedded_hooks.hpp")
set(PATCHKIT_HOOK_DEPENDS
    "${PATCHKIT_SCRIPTS_DIR}/apt-maintenance.sh"
    "${PATCHKIT_SCRIPTS_DIR}/dnf-maintenance.sh"
    "${PATCHKIT_SCRIPTS_DIR}/lib/path.sh"
    "${PATCHKIT_SCRIPTS_DIR}/lib/validate.sh")
if(EXISTS "${PATCHKIT_SCRIPTS_DIR}/lib/log.sh")
    list(APPEND PATCHKIT_HOOK_DEPENDS "${PATCHKIT_SCRIPTS_DIR}/lib/log.sh")
endif()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${PATCHKIT_HOOK_DEPENDS})
file(READ "${PATCHKIT_SCRIPTS_DIR}/lib/path.sh" KIT_INLINE_PATH)
file(READ "${PATCHKIT_SCRIPTS_DIR}/lib/validate.sh" KIT_INLINE_VALIDATE)
if(EXISTS "${PATCHKIT_SCRIPTS_DIR}/lib/log.sh")
    file(READ "${PATCHKIT_SCRIPTS_DIR}/lib/log.sh" KIT_INLINE_LOG)
else()
    set(KIT_INLINE_LOG "")
endif()
function(patchkit_inline_hook output source fallback)
    if(EXISTS "${source}")
        file(READ "${source}" hook)
        string(REPLACE "\r\n" "\n" hook "${hook}")
        string(REPLACE ". \"$(dirname \"$0\")/lib/path.sh\"" "${KIT_INLINE_PATH}" hook "${hook}")
        string(REPLACE ". \"$(dirname \"$0\")/lib/validate.sh\"" "${KIT_INLINE_VALIDATE}" hook "${hook}")
        if(NOT KIT_INLINE_LOG STREQUAL "")
            string(REPLACE ". \"$(dirname \"$0\")/lib/log.sh\"" "${KIT_INLINE_LOG}" hook "${hook}")
        endif()
        string(APPEND hook "\n")
    else()
        set(hook "#!/bin/sh\nprintf 'PatchKit: ${fallback} is not embedded in this build\\n' >&2\nexit 1\n")
    endif()
    set(${output} "${hook}" PARENT_SCOPE)
endfunction()
patchkit_inline_hook(PATCHKIT_APT_HOOK "${PATCHKIT_SCRIPTS_DIR}/apt-maintenance.sh" "apt-maintenance")
patchkit_inline_hook(PATCHKIT_DNF_HOOK "${PATCHKIT_SCRIPTS_DIR}/dnf-maintenance.sh" "dnf-maintenance")
file(WRITE "${PATCHKIT_HOOK_HEADER}"
    "// Generated from scripts/*-maintenance.sh. Do not edit.\n#pragma once\n\nnamespace patchkit::embedded {\n\ninline constexpr const char apt_hook[] = R\"PATCHKIT_HOOK(")
file(APPEND "${PATCHKIT_HOOK_HEADER}" "${PATCHKIT_APT_HOOK}")
file(APPEND "${PATCHKIT_HOOK_HEADER}" ")PATCHKIT_HOOK\";\n\ninline constexpr const char dnf_hook[] = R\"PATCHKIT_HOOK(")
file(APPEND "${PATCHKIT_HOOK_HEADER}" "${PATCHKIT_DNF_HOOK}")
file(APPEND "${PATCHKIT_HOOK_HEADER}" ")PATCHKIT_HOOK\";\n\n} // namespace patchkit::embedded\n")

add_library(patchkit_cli STATIC cli.cpp status.cpp deploy.cpp)
target_link_libraries(patchkit_cli PUBLIC patchkit_backend PRIVATE CLI11::CLI11 spdlog::spdlog Threads::Threads)
target_include_directories(patchkit_cli PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")

add_executable(patchkit main.cpp)
target_link_libraries(patchkit PRIVATE patchkit_cli)
set_target_properties(patchkit PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${PROJECT_BINARY_DIR}")
if(PATCHKIT_STATIC_MUSL)
    target_link_options(patchkit PRIVATE -static -static-libgcc -static-libstdc++ -Wl,--gc-sections
                        "$<$<CONFIG:Release>:-Wl,--strip-all>")
    add_custom_command(TARGET patchkit POST_BUILD
        COMMAND "${CMAKE_COMMAND}" "-DBINARY=$<TARGET_FILE:patchkit>" "-DREADELF=${CMAKE_READELF}"
                -P "${PROJECT_SOURCE_DIR}/cmake/CheckStatic.cmake" VERBATIM)
endif()
foreach(target IN ITEMS patchkit_protocol patchkit_backend patchkit_cli patchkit)
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic)
endforeach()
install(TARGETS patchkit RUNTIME DESTINATION bin)
