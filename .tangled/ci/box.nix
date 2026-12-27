# The tools the workflows run with. The runner keeps nix packages close by, so this takes seconds
# where installing them takes minutes. An ordinary Linux layout, so what npm and uv download runs too.
#   browser    the chromium the web checks drive, and fonts for it to draw with
#   live       webkit as well, and a chromium that plays AAC, installed as Chrome
{ pkgs ? import <nixpkgs> { }, browser ? false, live ? false }:
let
  # the last nixpkgs with the playwright apps/web has: playwright only drives its own version's browsers
  older = import (fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/009b59b3c14ef81f0d6fc247c717900e0256f8a2.tar.gz";
    sha256 = "12fxpc57pav0wx7kl6ds3m7m8bzsn5x53mr915q5hgrcridmymmf";
  }) { };
  browsers = older.playwright-driver.selectBrowsers { withChromium = false; withFirefox = false; withWebkit = live; };
  bun = pkgs.fetchzip {
    url = "https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip";
    hash = "sha256-mivfclyCSrE+PKkyT91F/kWh281nPL+nN0GKbSWp4OA=";
  };
in
pkgs.buildFHSEnv {
  name = "box";
  targetPkgs = p: with p; [
    cacert curl dig ffmpeg-headless flyctl gcc git gnumake jq nodejs_22 openssl openssl.dev pkg-config
    (postgresql_16.withPackages (q: [ q.pgvector ])) procps python3 redis stdenv.cc.cc.lib unzip uv which xz zig zlib
  ];
  profile = pkgs.lib.optionalString browser ''
    export PLAYWRIGHT_BROWSERS_PATH=${browsers} PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
    export FONTCONFIG_FILE=${pkgs.makeFontsConf { fontDirectories = with pkgs; [ freefont_ttf liberation_ttf noto-fonts-color-emoji ]; }}
  '' + pkgs.lib.optionalString live ''
    # webkit draws through EGL, here in software
    export __EGL_VENDOR_LIBRARY_FILENAMES=${older.mesa}/share/glvnd/egl_vendor.d/50_mesa.json LIBGL_DRIVERS_PATH=${older.mesa}/lib/dri
  '';
  extraBuildCommands = ''
    ln -s ${bun}/bun $out/usr/bin/bun
    ln -s bun $out/usr/bin/bunx
  '' + pkgs.lib.optionalString live ''
    mkdir -p $out/opt/google/chrome
    ln -s ${pkgs.chromium}/bin/chromium $out/opt/google/chrome/chrome
  '';
  # what a step leaves running in the background outlives the step
  unsharePid = false;
  dieWithParent = false;
  # What one step runs can't change what a later one starts with: that one may be given another key.
  # The folder above the repo is the runner's home, whose shell files every step reads.
  extraBwrapArgs = [
    "--ro-bind \"\${PWD%/*}\" \"\${PWD%/*}\"" "--bind \"$PWD\" \"$PWD\"" "--ro-bind \"$PWD/.tangled\" \"$PWD/.tangled\""
    "--ro-bind /var/tmp/box /var/tmp/box" "--bind /var/tmp/box/home /var/tmp/box/home"
    "--bind /var/tmp/box/tmp /tmp" "--bind /var/tmp/cache /cache"
  ];
  runScript = "bash";
}
