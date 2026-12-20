vcpkg_check_linkage(ONLY_STATIC_LIBRARY)
vcpkg_download_distfile(ARCHIVE
    URLS "https://github.com/PackageKit/PackageKit/archive/v${VERSION}.tar.gz"
    FILENAME "PackageKit-PackageKit-v${VERSION}.tar.gz"
    SHA512 dcc033f6e291246233ca532c6a533acc620464d7ef9648b0bb262a6cbb3d8f58b1e02a6850417904266144904030523e3770a845909209abcb8ed153df26af0b
)
vcpkg_extract_source_archive(SOURCE_PATH ARCHIVE "${ARCHIVE}")
file(INSTALL "${ARCHIVE}" DESTINATION "${CURRENT_PACKAGES_DIR}/share/${PORT}"
     RENAME packagekit-source.tar.gz)
file(COPY "${CMAKE_CURRENT_LIST_DIR}/CMakeLists.txt" DESTINATION "${SOURCE_PATH}")
vcpkg_cmake_configure(SOURCE_PATH "${SOURCE_PATH}" OPTIONS "-DPK_VERSION=${VERSION}")
vcpkg_cmake_install()
file(REMOVE_RECURSE "${CURRENT_PACKAGES_DIR}/debug/include")
vcpkg_install_copyright(FILE_LIST "${SOURCE_PATH}/COPYING" "${CMAKE_CURRENT_LIST_DIR}/LGPL-2.1.txt")
