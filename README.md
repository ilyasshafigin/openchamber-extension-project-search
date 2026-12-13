# Project Search

[Русская версия](README.ru.md)

Project Search adds file, symbol, and text search to the OpenChamber sidebar. Search is scoped to the current workspace, including when a session is open in a separate Git worktree.

## Install

OpenChamber 2.8.0 or newer is required.

To install from GitHub, open **Settings → Extensions** and add the repository URL:

<https://github.com/ilyasshafigin/openchamber-extension-project-search>

To install from a local checkout instead, add the extension directory—the folder containing `package.json`—in **Settings → Extensions**. Confirm the local service launch and requested permissions.

The service runs on the OpenChamber host. Install the required command-line tools there and make them available in the host process's `PATH`:

- `rg` (ripgrep) is required for file and text search.
- For symbol search, either `codegraph` or `ast-index` must be installed, with an index for the current workspace.

For example, Homebrew can install `rg` and `ast-index` with `brew install ripgrep` and `brew install defendend/ast-index/ast-index`; this is one installation option, not a platform requirement. See the [ripgrep installation guide](https://github.com/BurntSushi/ripgrep#installation) and [CodeGraph quick start](https://github.com/colbymchenry/codegraph#quick-start) for other tool instructions. A missing symbol index does not prevent file and text search. If `rg` is unavailable, symbol search can still work with an available index.

## Search

- Open **Project Search** from the magnifying-glass icon in the sidebar. On macOS, the visible sidebar panel can also be opened with `⌘⌥` and its number. When a session is open, **Project Search** is also available in the built-in `⌘P` action palette.
- On a phone, open a project session and select **Project Search** in the workspace. The extension must be installed and enabled on the connected OpenChamber server; search tools run on that server, not on the phone.
- **Files** searches file names and paths, **Symbols** searches code declarations, and **Text** searches file contents. Only the active tab runs a search. The query and selected scope are shared across tabs.
- The default **Project** scope respects `.gitignore` and other ordinary exclusions. **All files** also includes hidden, ignored, and generated files, except for the `.git` service area. This broadens file and text search but does not change which declarations are in a symbol index. There is no separate library scope.
- **Text** searches for a literal, case-insensitive substring by default, groups matches by file, and highlights matches in lines. The **Match case** and **Whole word** icons next to **Search in** narrow matches. The regular query and selected scope are remembered separately for each workspace. Text sent from a chat selection is not saved.
- Turn on **Use regular expression** (`.*`) to use ripgrep's default regex syntax, for example `TODO|FIXME`. The case, whole-word, and file mask controls still apply. **Search in project** starts a literal search when invoked on selected chat text.
- Enter a glob in **Include** (for example, `*.{kt,kts}`) or **Exclude** (for example, `**/generated/**`). Masks take effect automatically and don't override ignore rules in **Project**. Each field has its own dropdown of masks used in completed searches and a **×** to clear the field. History is kept per worktree on the current device when device storage is available.
- Press Enter in the search field to rerun the search. Clear the field with its × control or Escape.
- **Search in project** in a message-selection menu opens **Text** search with the selected text. **Search here** in a file or folder menu in the Files tree opens the panel with an empty query and limits search to that path. Text selected in the built-in Files editor is not passed to the extension.
- Select a result with the arrow keys and press Enter, or click it, to open the read-only preview screen. It shows the full UTF-8 text up to 1 MiB and 10,000 lines, and scrolls to the matching line when there is one. For larger files, it shows an excerpt instead. Recognized file types are syntax-highlighted when the preview is within the highlighting size limit; unsupported types and larger previews remain plain text. Select the back arrow (**←**) to return to the same search.
- To open a file in the built-in Files view, use **Copy path**, paste the path into `⌘P`, and select the file. The panel does not open files directly and does not require Accessibility permission.
- In the preview, **Add to chat** appends a relative `path:line` reference (or just the path when there is no line) to the open chat's draft. This is plain editable text, not a clickable link. Existing draft text is preserved; the text can be edited or removed, and the extension does not send the message.

### Symbol search

- **Auto** prefers CodeGraph when an index for the current workspace is available; otherwise it uses an available `ast-index` index. An index belonging to another workspace is not used.
- **CodeGraph** and **ast-index** select a provider explicitly. An empty result or unavailable selected provider does not trigger a fallback. The panel reports why an appropriate index is unavailable; file and text search remain available.
- If CodeGraph reports that its index may be stale, the panel shows a warning and searches the available data. Check and update the index from a terminal with `codegraph status` and `codegraph sync`. If a full rebuild is needed, CodeGraph will suggest `codegraph index`. Initialize an index separately for a new workspace with `codegraph init`, if needed.
- The panel does not determine whether an `ast-index` index is up to date. Use **Create index** or **Update index** in the panel to build or update it explicitly.

## Build and checks

Use Bun and run these commands from the extension directory. Running the full test suite requires Bun, `rg`, and `ast-index` available in `PATH`, plus a POSIX host. Tests use real `rg` and `ast-index`; provider stubs use `/bin/sh` and `/bin/sleep`. CodeGraph is stubbed and does not need to be installed to run the tests.

```sh
bun install --frozen-lockfile
bun run check
bun test
bun run build
bun run guest-check
```

OpenChamber loads the built files; it does not compile TypeScript during installation. When changing source files, run the build and include the updated `panel/main.js` and `service/main.js`.

## License

Project Search is released under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the bundled OpenChamber SDK license.
