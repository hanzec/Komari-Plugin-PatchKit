if(NOT PATCHKIT_STATIC_MUSL OR PATCHKIT_COVERAGE)
    # Development and instrumented binaries are not release artifacts.
    return()
endif()
add_custom_target(release
    COMMAND "${CMAKE_COMMAND}"
        "-DVERSION=${PROJECT_VERSION}" "-DCOLLECTOR=$<TARGET_FILE:patchkit>"
        "-DSCRIPTS=${PROJECT_BINARY_DIR}/plugin/scripts"
        "-DSHARE=${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}/share"
        "-DDIST=${PATCHKIT_DIST}" "-DARCH=${CMAKE_SYSTEM_PROCESSOR}"
        -P "${CMAKE_CURRENT_LIST_DIR}/Package.cmake"
    DEPENDS plugin patchkit VERBATIM)
