"""Isolated local APT repository for disposable Ubuntu test containers."""

# Create packages without files, scripts or triggers. Keep the system's own
# package lists out of every test transaction, including the full upgrade.
REPO = r"""
mkdir -p /repo /run/pkg/DEBIAN /run/lists/partial
printf 'Dir::Etc::sourcelist "/etc/apt/patchkit.list";\nDir::Etc::sourceparts "-";\nDir::State::Lists "/run/lists";\n' > /etc/apt/apt.conf.d/99patchkit
echo 'deb [trusted=yes] file:/repo ./' > /etc/apt/patchkit.list
cd /repo
package() {
    file=$1_$2.deb
    printf 'Package: %s\nVersion: %s\nArchitecture: all\nMaintainer: Test <test@example.org>\nDescription: Fixture\n' "$1" "$2" > /run/pkg/DEBIAN/control
    if [ "$#" -gt 2 ]; then echo "Depends: $3" >> /run/pkg/DEBIAN/control; fi
    dpkg-deb --build /run/pkg "$file" >/dev/null
    cat /run/pkg/DEBIAN/control >> Packages
    printf 'Filename: ./%s\nSize: %s\nSHA256: %s\n\n' "$file" "$(stat -c %s "$file")" "$(sha256sum "$file" | cut -d' ' -f1)" >> Packages
}
"""
INITIAL = REPO + r"""
for p in pkfixture-a pkfixture-b pkfixture-c pkfixture-d; do
    package "$p" 1
    dpkg -i "$file"
done
: > Packages
package pkfixture-a 2
package pkfixture-b 2
package pkfixture-fresh 1
"""
