# VPN (Tor)

No code is compiled here. The feature is `src/Vpn.sys.mjs`; this folder holds
its tests and the downloaded Tor Expert Bundle.

- `node packages/vpn/test.mjs`: tests the scope rules and address handling
  without Firefox.
- `tools\build-vpn.ps1 -Version x.y.z`: downloads the Tor Expert Bundle into
  `packages\vpn\download\` and installs `tor\` and `data\` next to firefox.exe
  in the build output (`<objdir>\dist\bin\dockdragon-vpn\`).
