find_program(NPM_EXECUTABLE NAMES npm.cmd npm REQUIRED)
set(stage "${PROJECT_BINARY_DIR}/plugin")
set(npm_dir "${CMAKE_CURRENT_BINARY_DIR}/npm")
set(compiler "${npm_dir}/node_modules/typescript/bin/tsc")
set(archive "${PATCHKIT_DIST}/komari-plugin-patchkit.zip")

file(READ "${CMAKE_CURRENT_SOURCE_DIR}/komari-plugin.json" manifest)
string(JSON plugin_version GET "${manifest}" version)
if(NOT plugin_version STREQUAL PROJECT_VERSION)
    message(FATAL_ERROR "Plugin and collector versions must match")
endif()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS komari-plugin.json)

# Keep npm's install tree private to this build, including on Windows.
file(MAKE_DIRECTORY "${npm_dir}" "${stage}/pages" "${stage}/lib" "${stage}/scripts")
add_custom_command(OUTPUT "${compiler}"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different
            "${CMAKE_CURRENT_SOURCE_DIR}/package.json" "${CMAKE_CURRENT_SOURCE_DIR}/package-lock.json" .
    COMMAND "${NPM_EXECUTABLE}" ci --include=dev --ignore-scripts --no-fund --no-audit
    DEPENDS package.json package-lock.json
    WORKING_DIRECTORY "${npm_dir}" VERBATIM)

set(runtime lib/download.js lib/engine.js lib/identity.js lib/maintenance.js lib/protocol.js
            lib/store.js lib/worker.js pages/app.js)
set(scripts script.js lib/api.js ${runtime})
set(resources komari-plugin.json pages/index.html pages/style.css)
set(files ${scripts} ${resources})
set(outputs ${files})
list(TRANSFORM outputs PREPEND "${stage}/")
add_custom_command(OUTPUT ${outputs}
    COMMAND "${NODE_EXECUTABLE}" "${compiler}" --project tsconfig.json --outDir "${stage}"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different komari-plugin.json "${stage}/"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different pages/index.html pages/style.css "${stage}/pages/"
    DEPENDS "${compiler}" tsconfig.json script.ts lib/api.ts lib/contracts.d.ts lib/host.d.ts
            ${runtime} ${resources}
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" VERBATIM)
add_custom_target(plugin_typescript DEPENDS ${outputs})

# The Agent, administrator commands and downloadable scripts use the same sources.
set(script_dir "${PROJECT_SOURCE_DIR}/scripts")
set(grants "${stage}/pages/apt-grants.js")
set(permissions "${stage}/lib/permissions.js")
set(services "${stage}/lib/services.js")
set(apt_policy "${stage}/scripts/patchkit-apt-policy.sh")
set(probe "${stage}/scripts/patchkit-permissions.sh")
set(admin_files scripts/patchkit-apt-policy.sh scripts/patchkit-permissions.sh)
add_custom_command(OUTPUT "${grants}" "${permissions}" "${apt_policy}" "${probe}" "${services}"
    COMMAND "${CMAKE_COMMAND}" "-DOUTPUT=${grants}" "-DPOLICY=${apt_policy}" "-DVERSION=${PROJECT_VERSION}"
            "-DSCRIPTS=${script_dir}" "-DPROBE=${probe}" "-DPERMISSIONS=${permissions}"
            "-DSERVICES=${services}"
            -P "${PROJECT_SOURCE_DIR}/cmake/PermissionScripts.cmake"
    DEPENDS pages/apt-grants.js.in lib/permissions.js.in lib/services.js.in "${script_dir}/apt-policy.sh.in"
            "${script_dir}/restart-services.sh" "${script_dir}/worker-path.sh"
            "${script_dir}/apt-maintenance.sh" "${script_dir}/permissions.sh" "${PROJECT_SOURCE_DIR}/cmake/PermissionScripts.cmake"
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" VERBATIM)

set(privilege "${stage}/scripts/privilege-helper.sh")
list(APPEND admin_files scripts/privilege-helper.sh)
configure_file("${script_dir}/privilege-helper.sh" "${privilege}" COPYONLY)
if(PATCHKIT_BUILD_COLLECTOR AND PATCHKIT_STATIC_MUSL)
    set(binary "-DCOLLECTOR=$<TARGET_FILE:patchkit>")
    set(dependency patchkit)
endif()
set(deployment "${stage}/lib/deployment.js")
add_custom_command(OUTPUT "${deployment}"
    COMMAND "${CMAKE_COMMAND}" ${binary} "-DVERSION=${PROJECT_VERSION}"
            "-DMANIFEST=${CMAKE_CURRENT_SOURCE_DIR}/komari-plugin.json"
            "-DTEMPLATE=${script_dir}/deploy.sh.in" "-DPRIVILEGE=${privilege}"
            "-DOUTPUT=${deployment}" "-DPOLICY=${apt_policy}"
            -P "${PROJECT_SOURCE_DIR}/cmake/Deployment.cmake"
    DEPENDS ${dependency} "${apt_policy}" "${script_dir}/deploy.sh.in" "${privilege}"
            komari-plugin.json "${PROJECT_SOURCE_DIR}/cmake/Deployment.cmake" VERBATIM)

# Komari expects the manifest at the root. Only include runtime files.
add_custom_command(OUTPUT "${archive}"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${PATCHKIT_DIST}"
    COMMAND "${CMAKE_COMMAND}" -E tar cf "${archive}" --format=zip --mtime=2000-01-01 --
            ${files} lib/deployment.js lib/permissions.js lib/services.js pages/apt-grants.js ${admin_files}
    DEPENDS ${outputs} "${deployment}" "${grants}" "${permissions}" "${services}" "${probe}" "${privilege}"
    WORKING_DIRECTORY "${stage}" VERBATIM)
add_custom_target(plugin ALL DEPENDS "${archive}")
add_dependencies(plugin plugin_typescript)
