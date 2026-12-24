add_test(NAME plugin COMMAND "${NODE_EXECUTABLE}" --test
         "${CMAKE_CURRENT_SOURCE_DIR}/plugin.test.js" "${CMAKE_CURRENT_SOURCE_DIR}/protocol.test.js"
         "${CMAKE_CURRENT_SOURCE_DIR}/schema.test.js" "${CMAKE_CURRENT_SOURCE_DIR}/permissions.test.js"
         "${CMAKE_CURRENT_SOURCE_DIR}/services.test.js" "${CMAKE_CURRENT_SOURCE_DIR}/contracts.test.js")
set_tests_properties(plugin PROPERTIES ENVIRONMENT "PATCHKIT_PLUGIN_DIR=${PROJECT_BINARY_DIR}/plugin")
if(PATCHKIT_BUILD_COLLECTOR)
    find_package(GTest CONFIG REQUIRED)
    include(GoogleTest)
    add_executable(native_test native_test.cpp)
    target_link_libraries(native_test PRIVATE patchkit_protocol GTest::gtest_main)
    target_compile_definitions(native_test PRIVATE PATCHKIT_EXAMPLE_DIR="${PROJECT_SOURCE_DIR}/doc/examples")
    gtest_discover_tests(native_test)

    add_executable(backend_test backend_test.cpp)
    target_link_libraries(backend_test PRIVATE patchkit_backend GTest::gtest_main)
    # Intercept external requests only in the test binary. Tests use real
    # PackageKit results and GLib objects without touching the system bus.
    foreach(symbol IN ITEMS g_bus_get_sync g_dbus_connection_call_sync pk_client_get_updates
                            pk_client_resolve pk_client_get_packages pk_client_get_update_detail_async)
        target_link_options(backend_test PRIVATE "LINKER:--wrap=${symbol}")
    endforeach()
    if(PATCHKIT_STATIC_MUSL)
        target_link_options(backend_test PRIVATE -static)
    endif()
    gtest_discover_tests(backend_test)

    add_executable(cli_test cli_test.cpp)
    target_link_libraries(cli_test PRIVATE patchkit_cli GTest::gtest)
    target_link_options(cli_test PRIVATE "LINKER:--wrap=execve")
    if(PATCHKIT_STATIC_MUSL)
        target_link_options(cli_test PRIVATE -static)
    endif()
    gtest_discover_tests(cli_test PROPERTIES TIMEOUT 10)

    add_test(NAME cli COMMAND "${CMAKE_COMMAND}" "-DBINARY=$<TARGET_FILE:patchkit>"
             "-DVERSION=${PROJECT_VERSION}" -P "${CMAKE_CURRENT_SOURCE_DIR}/cli.cmake")
endif()
