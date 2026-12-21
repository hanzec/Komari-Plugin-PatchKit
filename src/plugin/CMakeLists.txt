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

set(scripts script.js lib/api.js lib/download.js lib/engine.js lib/identity.js lib/protocol.js lib/store.js lib/worker.js pages/app.js)
set(resources komari-plugin.json pages/index.html pages/style.css)
set(files ${scripts} ${resources})
set(outputs ${files})
list(TRANSFORM outputs PREPEND "${stage}/")
add_custom_command(OUTPUT ${outputs}
    COMMAND "${NODE_EXECUTABLE}" "${compiler}" --project tsconfig.json --outDir "${stage}"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different komari-plugin.json "${stage}/"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different pages/index.html pages/style.css "${stage}/pages/"
    DEPENDS "${compiler}" tsconfig.json script.ts lib/api.ts lib/contracts.d.ts lib/host.d.ts
            lib/download.js lib/engine.js lib/identity.js lib/protocol.js lib/store.js lib/worker.js pages/app.js ${resources}
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" VERBATIM)
add_custom_target(plugin_typescript DEPENDS ${outputs})

if(PATCHKIT_BUILD_COLLECTOR AND PATCHKIT_STATIC_MUSL)
    set(binary "-DCOLLECTOR=$<TARGET_FILE:patchkit>")
    set(dependency patchkit)
endif()
set(deployment "${stage}/lib/deployment.js")
add_custom_command(OUTPUT "${deployment}"
    COMMAND "${CMAKE_COMMAND}" ${binary} "-DVERSION=${PROJECT_VERSION}"
            "-DMANIFEST=${CMAKE_CURRENT_SOURCE_DIR}/komari-plugin.json"
            "-DTEMPLATE=${CMAKE_CURRENT_SOURCE_DIR}/deploy.sh.in" "-DOUTPUT=${deployment}"
            -P "${PROJECT_SOURCE_DIR}/cmake/Deployment.cmake"
    DEPENDS ${dependency} deploy.sh.in komari-plugin.json "${PROJECT_SOURCE_DIR}/cmake/Deployment.cmake" VERBATIM)

# Komari expects the manifest at the root. Only include runtime files.
add_custom_command(OUTPUT "${archive}"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${PATCHKIT_DIST}"
    COMMAND "${CMAKE_COMMAND}" -E tar cf "${archive}" --format=zip --mtime=2000-01-01 -- ${files} lib/deployment.js
    DEPENDS ${outputs} "${deployment}"
    WORKING_DIRECTORY "${stage}" VERBATIM)
add_custom_target(plugin ALL DEPENDS "${archive}")
add_dependencies(plugin plugin_typescript)
