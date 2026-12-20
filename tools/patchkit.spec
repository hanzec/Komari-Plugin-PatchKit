# PyInstaller one-file collector. PackageKit and GLib must use the same native
# ABI as the node's D-Bus client. Only freeze Python and the gi Python bindings.
from pathlib import Path

source = Path(SPECPATH).parent / "collector"
analysis = Analysis(
    [str(source / "__main__.py")],
    pathex=[str(source)],
    hiddenimports=["gi.overrides.GLib", "gi.overrides.GObject", "gi.overrides.Gio"],
    excludes=["gi.repository.PackageKitGlib", "tkinter", "unittest"],
)
analysis.exclude_system_libraries()
analysis.datas = [row for row in analysis.datas if row[0] == "base_library.zip"]
pyz = PYZ(analysis.pure)
exe = EXE(
    pyz, analysis.scripts, analysis.binaries, analysis.datas, [],
    name="patchkit-linux-amd64", console=True, strip=False, upx=False,
)
