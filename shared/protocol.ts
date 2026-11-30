export type SearchGroup = 'files' | 'symbols' | 'text';
export type SearchScope = 'project' | 'all';
export type SymbolProvider = 'codegraph' | 'ast-index';
export type SymbolEngine = 'auto' | SymbolProvider;

export type PathFilter = {
  path: string;
  kind: 'file' | 'directory';
};

export type SearchRequest = {
  id: string;
  directory: string;
  query: string;
  scope: SearchScope;
  filter?: PathFilter;
  group: SearchGroup;
  symbolEngine?: SymbolEngine;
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
};

export type ErrorResponse = { message: string };
