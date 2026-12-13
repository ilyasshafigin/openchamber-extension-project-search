# Changelog

## [0.4.0]

### Added

- Added offline syntax highlighting for recognized file types in previews; unsupported types and previews above the highlighting size limit remain plain text.

### Changed

- Moved the file preview to a separate screen in Project Search; the back arrow returns to the same search.

## [0.3.0]

### Added

- Added text-search controls for case-sensitive and whole-word matching, regular expressions, include/exclude file masks, and mask history.

### Changed

- Split search into **Files**, **Symbols**, and **Text** tabs; only the active tab runs a search.
- Expanded previews to show full UTF-8 text up to 1 MiB and 10,000 lines, with excerpts for larger files.
- Pressing Enter in the search field reruns the search.

### Documentation

- Added screenshots to the README.

## [0.2.0]

### Added

- Introduced file, symbol, and literal text search, scoped to the current workspace, including Git worktrees.
- Added code excerpts in search previews, **Copy path**, and **Add to chat**, which appends a `path:line` reference to the chat draft.
- Added search actions from the sidebar and contextual menus.
