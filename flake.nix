{
  description = "Arffornia playtest kit: the `playtest` CLI (up, status, extend, down, checklist, card, guide, report)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (pkgs: let
        kit = pkgs.lib.cleanSourceWith {
          src = ./.;
          filter = path: type: let rel = pkgs.lib.removePrefix (toString ./. + "/") (toString path); in
            rel == "package.json" || rel == "kit" || rel == "checklists"
            || pkgs.lib.hasPrefix "kit/" rel || pkgs.lib.hasPrefix "checklists/" rel;
        };
        # `playtest demo` starts the real client: GLFW, OpenAL and WebGUI's Chromium dlopen these.
        demoLibs = pkgs.lib.makeLibraryPath (with pkgs; [
          libGL libglvnd openal libpulseaudio pipewire alsa-lib udev flite
          libx11 libxext libxcursor libxrandr libxi libxxf86vm libxrender libxfixes libxcb libxau libxdmcp
          libxcomposite libxdamage libxtst wayland libxkbcommon
          glib nss nspr dbus atk at-spi2-atk at-spi2-core cups libgbm expat pango cairo systemdMinimal stdenv.cc.cc.lib
        ]) + ":${pkgs.jdk21}/lib/openjdk/lib";
      in rec {
        playtest = pkgs.writeShellApplication {
          name = "playtest";
          # The kit shells out to gh (REST only) and git; Java 21 runs `--local` environments.
          # The whole kit (lib/, checklists/) goes to the store, not only the entry file.
          runtimeInputs = [ pkgs.nodejs_22 pkgs.gh pkgs.git pkgs.jdk21_headless ]
            ++ pkgs.lib.optionals pkgs.stdenv.isLinux [ pkgs.portablemc pkgs.util-linux ];
          text = pkgs.lib.optionalString pkgs.stdenv.isLinux ''
            export ARF_DEMO_JAVA=${pkgs.jdk21}/bin/java
            export ARF_DEMO_LIBS=${demoLibs}
          '' + ''exec node ${kit}/kit/playtest.mjs "$@"'';
        };
        default = playtest;
      });

      apps = forAll (pkgs: rec {
        playtest = { type = "app"; program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.playtest}/bin/playtest"; };
        default = playtest;
      });
    };
}
