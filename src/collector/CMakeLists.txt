find_package(CLI11 CONFIG REQUIRED)
find_package(spdlog CONFIG REQUIRED)
find_package(nlohmann_json CONFIG REQUIRED)
find_package(Threads REQUIRED)
find_package(PkgConfig REQUIRED)
pkg_check_modules(GLIB REQUIRED IMPORTED_TARGET gio-unix-2.0)

# Require our static client even when the build host has a system .so.
set(pk_root "${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}")
find_file(PK_ARCHIVE libpackagekit-glib2.a PATHS "${pk_root}/lib" NO_DEFAULT_PATH REQUIRED)
add_library(PackageKit::Client STATIC IMPORTED)
set_target_properties(PackageKit::Client PROPERTIES
    IMPORTED_LOCATION "${PK_ARCHIVE}"
    INTERFACE_INCLUDE_DIRECTORIES "${pk_root}/include"
    INTERFACE_LINK_LIBRARIES PkgConfig::GLIB)

add_library(patchkit_protocol STATIC protocol.cpp)
target_compile_features(patchkit_protocol PUBLIC cxx_std_17)
target_compile_definitions(patchkit_protocol PUBLIC PATCHKIT_VERSION="${PROJECT_VERSION}")
target_include_directories(patchkit_protocol PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")
target_link_libraries(patchkit_protocol PUBLIC nlohmann_json::nlohmann_json)

add_executable(patchkit main.cpp backend.cpp)
target_link_libraries(patchkit PRIVATE patchkit_protocol CLI11::CLI11 spdlog::spdlog
                      PackageKit::Client Threads::Threads)
set_target_properties(patchkit PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${PROJECT_BINARY_DIR}")
foreach(target IN ITEMS patchkit_protocol patchkit)
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic)
endforeach()
install(TARGETS patchkit RUNTIME DESTINATION bin)
