if(NOT BUILD_TESTING OR NOT PATCHKIT_BUILD_COLLECTOR OR NOT CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
    message(FATAL_ERROR "PATCHKIT_COVERAGE requires GCC, BUILD_TESTING and PATCHKIT_BUILD_COLLECTOR")
endif()
find_program(GCOVR_EXECUTABLE gcovr REQUIRED)
find_program(GCOV_TOOL_EXECUTABLE gcov-tool REQUIRED)

# Instrument only the production translation units. Keep GoogleTest,
# dependencies and test doubles out of the denominator.
foreach(target IN ITEMS patchkit_protocol patchkit_backend patchkit_cli patchkit)
    target_compile_options(${target} PRIVATE -O0 -g --coverage)
endforeach()
foreach(target IN ITEMS patchkit native_test backend_test cli_test)
    target_link_options(${target} PRIVATE --coverage)
endforeach()

set(report "${PROJECT_BINARY_DIR}/coverage")
add_custom_target(coverage
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${report}"
    COMMAND "${CMAKE_COMMAND}" "-DOBJECT_DIR=${PROJECT_BINARY_DIR}/src/collector/CMakeFiles"
            -P "${PROJECT_SOURCE_DIR}/cmake/ResetCoverage.cmake"
    COMMAND "${CMAKE_COMMAND}" -E rm -rf /tmp/patchkit-gcov
    COMMAND "${CMAKE_CTEST_COMMAND}" --test-dir "${PROJECT_BINARY_DIR}" --output-on-failure --no-tests=error
    COMMAND "${CMAKE_COMMAND}" "-DOBJECT_DIR=${PROJECT_BINARY_DIR}/src/collector/CMakeFiles"
            "-DUNPRIVILEGED_DIR=/tmp/patchkit-gcov" "-DGCOV_TOOL=${GCOV_TOOL_EXECUTABLE}"
            -P "${PROJECT_SOURCE_DIR}/cmake/MergeCoverage.cmake"
    COMMAND "${GCOVR_EXECUTABLE}" --root "${PROJECT_SOURCE_DIR}"
            --filter "src/collector/.*[.]cpp$" --exclude-throw-branches --exclude-unreachable-branches
            --fail-under-line 90 --fail-under-branch 90 --fail-under-function 90
            --txt "${report}/coverage.txt" --json-summary "${report}/summary.json"
            --html-details "${report}/index.html" --print-summary --delete
            "${PROJECT_BINARY_DIR}/src/collector"
    DEPENDS patchkit plugin native_test backend_test cli_test
    WORKING_DIRECTORY "${PROJECT_SOURCE_DIR}" USES_TERMINAL VERBATIM)
