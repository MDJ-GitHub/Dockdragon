# Dockdragon

Firefox ESR 153 fork with a dock of pinned, isolated web apps.

This repo holds only Dockdragon's own files. Firefox's source and the build
output live outside it:

- Firefox source: `C:\Home\Documents\Projects\Dockdragon\mozilla-source\firefox`
- Build output:   `C:\ddobj`

## Workflow

1. Edit files in `src/`.
2. PowerShell, from this folder: `powershell -ExecutionPolicy Bypass -File tools\sync.ps1`
3. MozillaBuild shell, in the firefox folder: `./mach build` then `./mach run`

`MOZCONFIG` must point at this repo's `mozconfig`:
`export MOZCONFIG=/c/Home/Documents/Projects/Dockdragon/Dockdragon/mozconfig`

The only edit made to a Mozilla file is one line in
`browser/components/moz.build` (`DIRS += ["dockdragon"]`), added by `sync.ps1`.
