cmake_minimum_required(VERSION 3.25)
project(PK VERSION "${PK_VERSION}" LANGUAGES C)
find_package(PkgConfig REQUIRED)
pkg_check_modules(GLIB REQUIRED IMPORTED_TARGET gio-unix-2.0)
find_program(MKENUMS glib-mkenums REQUIRED)

# Upstream builds a shared_library unconditionally. Build just the client
# from the pinned tree, without the daemon, backends, tools or test binaries.
set(src "${CMAKE_CURRENT_SOURCE_DIR}/lib/packagekit-glib2")
set(gen "${CMAKE_CURRENT_BINARY_DIR}/packagekit-glib2")
file(GLOB sources "${src}/pk-*.c")
list(FILTER sources EXCLUDE REGEX "/pk-(test-.*|socket-example)\\.c$")
file(GLOB headers "${src}/*.h")
list(FILTER headers EXCLUDE REGEX "/(packagekit-private|pk-(.*-private|debug|console-shared|progress-bar|task-text|task-wrapper|spawn-polkit-agent))\\.h$")

file(MAKE_DIRECTORY "${gen}")
file(WRITE "${gen}/config.h" "/* No daemon features. */\n")
set(PK_MAJOR_VERSION "${PROJECT_VERSION_MAJOR}")
set(PK_MINOR_VERSION "${PROJECT_VERSION_MINOR}")
set(PK_MICRO_VERSION "${PROJECT_VERSION_PATCH}")
configure_file("${src}/pk-version.h.in" "${gen}/pk-version.h" @ONLY)
foreach(ext IN ITEMS c h)
    add_custom_command(OUTPUT "${gen}/pk-enum-types.${ext}"
        COMMAND "${MKENUMS}" --template "${src}/pk-enum-types.${ext}.template"
                --output "${gen}/pk-enum-types.${ext}" ${headers}
        DEPENDS ${headers} "${src}/pk-enum-types.${ext}.template" VERBATIM)
endforeach()

add_library(packagekit-glib2 STATIC ${sources} "${gen}/pk-enum-types.c" "${gen}/pk-enum-types.h")
target_include_directories(packagekit-glib2 PRIVATE "${src}" lib "${gen}" "${CMAKE_CURRENT_BINARY_DIR}")
target_compile_definitions(packagekit-glib2 PRIVATE PK_COMPILATION=1 G_LOG_DOMAIN="PackageKit"
    PACKAGE_LOCALE_DIR="/usr/share/locale" PACKAGE_DATA_DIR="/usr/share"
    PK_DB_DIR="/var/lib/PackageKit" LOCALSTATEDIR="/var" TESTDATADIR="/dev/null")
target_link_libraries(packagekit-glib2 PRIVATE PkgConfig::GLIB)
install(TARGETS packagekit-glib2 ARCHIVE DESTINATION lib)
install(FILES ${headers} "${gen}/pk-version.h" "${gen}/pk-enum-types.h"
        DESTINATION include/packagekit-glib2)
