export type SearchGroup = 'files' | 'symbols' | 'text';
export type SearchScope = 'project' | 'all';
export type SymbolProvider = 'codegraph' | 'ast-index';
export type SymbolEngine = 'auto' | SymbolProvider;

export type PathFilter = {
  path: string;
  kind: 'file' | 'directory';
};

export const MAX_FILE_MASK_LENGTH = 256;

export type TextSearchOptions = {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  include?: string;
  exclude?: string;
};

export type SearchRequest = {
  id: string;
  directory: string;
  query: string;
  scope: SearchScope;
  filter?: PathFilter;
  group: SearchGroup;
  symbolEngine?: SymbolEngine;
  textOptions?: TextSearchOptions;
};

export type ToolStatus = {
  state: 'ready' | 'missing' | 'no-index' | 'error';
  message?: string;
  stale?: boolean;
};

export type StatusResponse = {
  rg: ToolStatus;
  astIndex: ToolStatus;
  codeGraph: ToolStatus;
  symbolProvider: SymbolProvider;
};

export type SearchHit = {
  path: string;
  line?: number;
  column?: number;
  name?: string;
  kind?: string;
  snippet?: string;
  matchRanges?: { start: number; end: number }[];
  exact?: boolean;
};

export type SearchResponse = ToolStatus & {
  results: SearchHit[];
  truncated?: boolean;
  symbolProvider?: SymbolProvider;
};

export type PreviewResponse = {
  startLine: number;
  lines: string[];
  truncated: boolean;
};

export type ErrorResponse = { message: string };
