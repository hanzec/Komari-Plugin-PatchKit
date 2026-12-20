cmake_minimum_required(VERSION 3.25)
set(ENV{LC_ALL} C)
execute_process(COMMAND "${READELF}" -W -l -d "${BINARY}"
                OUTPUT_VARIABLE elf COMMAND_ERROR_IS_FATAL ANY)
if(elf MATCHES "INTERP|NEEDED")
    message(FATAL_ERROR "Collector has a runtime loader or a shared library dependency")
endif()
message(STATUS "Static collector verified, no PT_INTERP or DT_NEEDED")
