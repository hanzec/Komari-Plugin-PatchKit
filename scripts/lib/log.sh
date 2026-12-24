# Shared PatchKit log line. CMake inlines this fragment into scripts that are
# released or embedded without the scripts/lib directory.
# Usage: kit_log FD LEVEL STEP MESSAGE
kit_log() {
    printf '[PatchKit][%s][%s] %s\n' "$2" "$3" "$4" >&"$1" || :
}
