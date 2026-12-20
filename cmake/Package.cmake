cmake_minimum_required(VERSION 3.25)
if(NOT ARCH MATCHES "^(x86_64|amd64|AMD64)$")
    message(FATAL_ERROR "The release currently targets Linux amd64 only")
endif()
file(COPY_FILE "${COLLECTOR}" "${DIST}/patchkit-linux-amd64" ONLY_IF_DIFFERENT)
file(CHMOD "${DIST}/patchkit-linux-amd64" PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE
     GROUP_READ GROUP_EXECUTE WORLD_READ WORLD_EXECUTE)
file(COPY_FILE "${SHARE}/packagekit-glib2/packagekit-source.tar.gz"
               "${DIST}/packagekit-source.tar.gz" ONLY_IF_DIFFERENT)
set(notices "Komari PatchKit ${VERSION}\nPackageKit client source: packagekit-source.tar.gz\n")
string(APPEND notices "Rebuild: https://github.com/hanzec/Komari-Plugin-PatchKit/tree/v${VERSION}\n")
foreach(port IN ITEMS cli11 fmt nlohmann-json spdlog packagekit-glib2)
    file(READ "${SHARE}/${port}/copyright" license)
    string(APPEND notices "\n--- ${port} ---\n${license}\n")
endforeach()
file(WRITE "${DIST}/THIRD-PARTY-NOTICES.txt" "${notices}")
set(assets komari-plugin-patchkit.zip patchkit-linux-amd64 packagekit-source.tar.gz THIRD-PARTY-NOTICES.txt)
list(JOIN assets "\", \"" list)
file(WRITE "${DIST}/release.json"
"{
  \"version\": \"${VERSION}\",
  \"protocol\": {\"min\": 1, \"max\": 1},
  \"actions\": [\"doctor\", \"scan\"],
  \"assets\": [\"${list}\"]
}
")
set(sums "")
foreach(name IN ITEMS ${assets} release.json)
    file(SHA256 "${DIST}/${name}" sha)
    string(APPEND sums "${sha}  ${name}\n")
endforeach()
file(WRITE "${DIST}/SHA256SUMS" "${sums}")
message(STATUS "Release ${VERSION} in ${DIST}\n${sums}")
