cmake_minimum_required(VERSION 3.25)
get_filename_component(root "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
find_program(DOCKER_EXECUTABLE docker REQUIRED)
if(PATCHKIT_COVERAGE)
    set(build_args --target coverage-report --output type=local,dest=build/coverage)
else()
    set(build_args --output type=local,dest=dist)
endif()
execute_process(
    COMMAND "${DOCKER_EXECUTABLE}" build --platform linux/amd64 --progress plain
            --file cmake/docker/Dockerfile ${build_args} .
    WORKING_DIRECTORY "${root}" COMMAND_ERROR_IS_FATAL ANY)
