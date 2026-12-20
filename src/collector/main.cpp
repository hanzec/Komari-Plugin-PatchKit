#include "cli.hpp"

int main(int argc, char** argv) {
    return patchkit::run_cli(argc, argv, patchkit::collect);
}
