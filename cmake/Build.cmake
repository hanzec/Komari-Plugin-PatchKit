cmake_minimum_required(VERSION 3.25)
get_filename_component(root "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
find_program(DOCKER_EXECUTABLE docker REQUIRED)
execute_process(
    COMMAND "${DOCKER_EXECUTABLE}" build --platform linux/amd64 --progress plain
            --file cmake/docker/Dockerfile --output type=local,dest=dist .
    WORKING_DIRECTORY "${root}" COMMAND_ERROR_IS_FATAL ANY)
