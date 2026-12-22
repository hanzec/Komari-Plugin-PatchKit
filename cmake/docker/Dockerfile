FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS toolchain
WORKDIR /src
RUN apk add --no-cache bash build-base cmake ninja pkgconf git curl tar zip unzip python3 \
    glib-dev glib-static libffi-dev pcre2-static util-linux-static zlib-static gettext-static
ENV VCPKG_ROOT=/opt/vcpkg VCPKG_DISABLE_METRICS=1 VCPKG_MAX_CONCURRENCY=4 VCPKG_FORCE_SYSTEM_BINARIES=1
ARG VCPKG_COMMIT=dc8d75cfc3281b8e2a4ed8ee4163c891190df932
RUN git init -q "$VCPKG_ROOT" && \
    git -C "$VCPKG_ROOT" -c http.version=HTTP/1.1 fetch --depth 1 https://github.com/microsoft/vcpkg.git "$VCPKG_COMMIT" && \
    git -C "$VCPKG_ROOT" checkout --quiet --detach "$VCPKG_COMMIT" && \
    "$VCPKG_ROOT/bootstrap-vcpkg.sh" -disableMetrics -musl
FROM toolchain AS dependencies
COPY vcpkg*.json ./
COPY cmake/ports/ cmake/ports/
RUN --mount=type=cache,target=/root/.cache/vcpkg \
    "$VCPKG_ROOT/vcpkg" install --triplet x64-linux --x-feature=tests --x-install-root=/src/build/vcpkg_installed || \
    { tail -n 60 "$VCPKG_ROOT"/buildtrees/packagekit-glib2/*.log "$VCPKG_ROOT"/buildtrees/gtest/*.log; exit 1; }

FROM dependencies AS build-tools
RUN apk add --no-cache nodejs npm libeconf-dev

FROM scratch AS sources
COPY CMakeLists.txt CMakePresets.json ./
COPY cmake/*.cmake cmake/
COPY cmake/licenses/ cmake/licenses/
COPY doc/ doc/
COPY src/ src/
COPY scripts/ scripts/
COPY tests/ tests/

FROM build-tools AS coverage-build
RUN apk add --no-cache gcovr
COPY --from=sources / /src/
RUN cmake --preset release -DCMAKE_BUILD_TYPE=Debug -DPATCHKIT_COVERAGE=ON && \
    cmake --build --preset release --target coverage

FROM scratch AS coverage-report
COPY --from=coverage-build /src/build/coverage/ /

FROM build-tools AS builder
COPY --from=sources / /src/
RUN cmake --preset release && cmake --build --preset release && ctest --preset release && \
    cmake --build build --target release
RUN cd dist && sha256sum -c SHA256SUMS

FROM scratch AS smoke
COPY --from=builder /src/dist/ /dist/
RUN ["/dist/patchkit-linux-amd64", "--version"]

FROM scratch
COPY --from=smoke /dist/ /
