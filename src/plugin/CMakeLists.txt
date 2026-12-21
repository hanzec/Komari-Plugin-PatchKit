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
file(MAKE_DIRECTORY "${npm_dir}" "${stage}/pages")
add_custom_command(OUTPUT "${compiler}"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different
            "${CMAKE_CURRENT_SOURCE_DIR}/package.json" "${CMAKE_CURRENT_SOURCE_DIR}/package-lock.json" .
    COMMAND "${NPM_EXECUTABLE}" ci --include=dev --ignore-scripts --no-fund --no-audit
    DEPENDS package.json package-lock.json
    WORKING_DIRECTORY "${npm_dir}" VERBATIM)

set(runtime lib/download.js lib/engine.js lib/identity.js lib/maintenance.js lib/permissions.js lib/protocol.js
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

# Build both the inert setup file and its copyable fallback from one source.
set(grants "${stage}/pages/apt-grants.js")
set(apt_policy "${CMAKE_CURRENT_BINARY_DIR}/apt-policy.sh")
add_custom_command(OUTPUT "${grants}" "${apt_policy}"
    COMMAND "${CMAKE_COMMAND}" "-DOUTPUT=${grants}" "-DPOLICY=${apt_policy}" "-DVERSION=${PROJECT_VERSION}"
            -P "${PROJECT_SOURCE_DIR}/cmake/AptGrants.cmake"
    DEPENDS pages/apt-grants.js.in apt-policy.sh.in apt-maintenance.sh "${PROJECT_SOURCE_DIR}/cmake/AptGrants.cmake"
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" VERBATIM)

if(PATCHKIT_BUILD_COLLECTOR AND PATCHKIT_STATIC_MUSL)
    set(binary "-DCOLLECTOR=$<TARGET_FILE:patchkit>")
    set(dependency patchkit)
endif()
set(deployment "${stage}/lib/deployment.js")
add_custom_command(OUTPUT "${deployment}"
    COMMAND "${CMAKE_COMMAND}" ${binary} "-DVERSION=${PROJECT_VERSION}"
            "-DMANIFEST=${CMAKE_CURRENT_SOURCE_DIR}/komari-plugin.json"
            "-DTEMPLATE=${CMAKE_CURRENT_SOURCE_DIR}/deploy.sh.in" "-DOUTPUT=${deployment}" "-DPOLICY=${apt_policy}"
            -P "${PROJECT_SOURCE_DIR}/cmake/Deployment.cmake"
    DEPENDS ${dependency} "${apt_policy}" deploy.sh.in komari-plugin.json "${PROJECT_SOURCE_DIR}/cmake/Deployment.cmake" VERBATIM)

# Komari expects the manifest at the root. Only include runtime files.
add_custom_command(OUTPUT "${archive}"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${PATCHKIT_DIST}"
    COMMAND "${CMAKE_COMMAND}" -E tar cf "${archive}" --format=zip --mtime=2000-01-01 -- ${files} lib/deployment.js pages/apt-grants.js
    DEPENDS ${outputs} "${deployment}" "${grants}"
    WORKING_DIRECTORY "${stage}" VERBATIM)
add_custom_target(plugin ALL DEPENDS "${archive}")
add_dependencies(plugin plugin_typescript)
