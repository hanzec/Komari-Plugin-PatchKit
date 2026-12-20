add_test(NAME plugin COMMAND "${NODE_EXECUTABLE}" --test
         "${CMAKE_CURRENT_SOURCE_DIR}/plugin.test.js" "${CMAKE_CURRENT_SOURCE_DIR}/protocol.test.js")
set_tests_properties(plugin PROPERTIES ENVIRONMENT "PATCHKIT_PLUGIN_DIR=${PROJECT_BINARY_DIR}/plugin")
if(PATCHKIT_BUILD_COLLECTOR)
    add_executable(native_test native_test.cpp)
    target_link_libraries(native_test PRIVATE patchkit_protocol)
    add_test(NAME protocol COMMAND native_test)
    add_test(NAME cli COMMAND "${CMAKE_COMMAND}" "-DBINARY=$<TARGET_FILE:patchkit>"
             "-DVERSION=${PROJECT_VERSION}" -P "${CMAKE_CURRENT_SOURCE_DIR}/cli.cmake")
endif()
