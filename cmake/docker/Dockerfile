# Use the oldest glibc in the supported amd64 matrix.
FROM rockylinux:9@sha256:03303863808e9cd79f0c58c833db3e5f9cde9f2abe16804a267b05dc54af86e4 AS toolchain
WORKDIR /src
RUN dnf install -y --setopt=install_weak_deps=False gcc-c++ cmake make git-core tar zip unzip glib2-devel pkgconf-pkg-config python3-pip && dnf clean all
RUN python3 -m pip install --no-cache-dir --disable-pip-version-check ninja==1.11.1.4
ENV VCPKG_ROOT=/opt/vcpkg VCPKG_DISABLE_METRICS=1 VCPKG_MAX_CONCURRENCY=4
ARG VCPKG_COMMIT=dc8d75cfc3281b8e2a4ed8ee4163c891190df932
RUN git init -q "$VCPKG_ROOT" && \
    git -C "$VCPKG_ROOT" -c http.version=HTTP/1.1 fetch --depth 1 https://github.com/microsoft/vcpkg.git "$VCPKG_COMMIT" && \
    git -C "$VCPKG_ROOT" checkout --quiet --detach "$VCPKG_COMMIT" && \
    "$VCPKG_ROOT/bootstrap-vcpkg.sh" -disableMetrics
FROM toolchain AS dependencies
COPY vcpkg*.json ./
COPY cmake/ports/ cmake/ports/
RUN --mount=type=cache,target=/root/.cache/vcpkg \
    "$VCPKG_ROOT/vcpkg" install --triplet x64-linux --x-install-root=/src/build/vcpkg_installed || \
    { tail -n 60 "$VCPKG_ROOT"/buildtrees/packagekit-glib2/*.log; exit 1; }


FROM dependencies AS builder
RUN dnf -y module enable nodejs:22 && \
    dnf install -y --setopt=install_weak_deps=False nodejs npm && dnf clean all && \
    cmake --version && node --version
COPY CMakeLists.txt CMakePresets.json ./
COPY cmake/*.cmake cmake/
COPY src/ src/
COPY tests/ tests/
RUN cmake --preset release && cmake --build --preset release && ctest --preset release && \
    cmake --build build --target release
RUN ldd dist/patchkit-linux-amd64 > deps.txt && cat deps.txt && \
    ! grep -Ei 'not found|packagekit|girepository|python|spdlog|libfmt' deps.txt && \
    (cd dist && sha256sum --strict -c SHA256SUMS)

FROM scratch
COPY --from=builder /src/dist/ /
