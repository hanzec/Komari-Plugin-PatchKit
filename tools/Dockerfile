# Build on the oldest glibc in the supported x86-64 matrix (EL9).
FROM rockylinux:9@sha256:03303863808e9cd79f0c58c833db3e5f9cde9f2abe16804a267b05dc54af86e4 AS builder
WORKDIR /src
RUN dnf install -y --setopt=install_weak_deps=False python3-pip python3-gobject-base binutils && dnf clean all
COPY tools/requirements-build.txt tools/
RUN python3 -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: -r tools/requirements-build.txt
COPY tools/patchkit.spec tools/
COPY collector/*.py collector/
ENV PYTHONHASHSEED=0
RUN python3 -m PyInstaller --noconfirm tools/patchkit.spec && \
    { printf 'PatchKit Linux x86-64 frozen collector\n\n'; \
      rpm -q --qf '%{NAME} %{VERSION} (Rocky Linux 9 source: %{SOURCERPM})\n' python3-libs python3-gobject-base; \
      printf '\nPython\n'; cat /usr/lib64/python3.9/LICENSE.txt; \
      printf '\nPyGObject (https://gitlab.gnome.org/GNOME/pygobject)\n'; \
      cat /usr/share/licenses/python3-gobject-base-noarch/COPYING; \
      printf '\nPyInstaller\n'; cat /usr/local/lib/python3.9/site-packages/pyinstaller-*.dist-info/licenses/COPYING.txt; \
    } > dist/THIRD-PARTY-NOTICES.txt
# This image only has the GI runtime. Without the PackageKit typelib doctor
# must return the expected protocol error rather than crash in the bootloader.
RUN status=0; dist/patchkit-linux-amd64 doctor > doctor.out || status=$?; \
    test "$status" = 1 && grep -q '^PATCHKIT/1 .*"code":"TYPELIB_MISSING"' doctor.out
FROM scratch
COPY --from=builder /src/dist/ /
