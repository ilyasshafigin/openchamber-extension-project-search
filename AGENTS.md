# Project Search extension

These instructions apply to the entire Project Search repository.

## Source of truth

- Treat the extension manifest, implementation, and tests as the source of truth for its behavior. Do not document unsupported OpenChamber APIs, permissions, host behavior, or platform guarantees.
- Keep `README.md` and `README.ru.md` aligned when user-visible behavior or setup instructions change. Each README links to the other language version.
- Keep documentation specific to this extension. Do not rely on paths, scripts, tools, or assumptions from another repository.

## Development

- Use Bun. From this directory, install locked dependencies with `bun install --frozen-lockfile`.
- The package scripts provide `bun run check`, `bun test`, `bun run build`, and `bun run guest-check`.
- When source changes affect the extension bundles, run the build and commit the corresponding generated `panel/main.js` and `service/main.js`; OpenChamber loads those files rather than compiling TypeScript at installation time.
- Running the full test suite requires Bun, `rg`, and `ast-index` available in `PATH`, plus a POSIX host. Tests use real `rg` and `ast-index`; provider stubs use `/bin/sh` and `/bin/sleep`. CodeGraph is stubbed and does not need to be installed for tests.
- Preserve the declared OpenChamber SDK dependency and engine compatibility unless a deliberate compatibility change is made and verified.

## Documentation

- Write and maintain user-facing documentation in English and Russian. Preserve exact command names, UI labels, paths, and identifiers.
- Document only verified behavior. In particular, distinguish host-side service execution from the extension panel, and distinguish adding text to a chat draft from sending a message.
- Do not add claims about licensing, releases, continuous integration, or supported platforms unless confirmed by repository sources.
