# Discard counters from test discovery, manual runs or interrupted builds.
if(NOT IS_DIRECTORY "${OBJECT_DIR}" OR NOT OBJECT_DIR MATCHES "/src/collector/CMakeFiles$")
    message(FATAL_ERROR "Expected collector object directory")
endif()
file(GLOB_RECURSE counters "${OBJECT_DIR}/*.gcda")
if(counters)
    file(REMOVE ${counters})
endif()
