import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";
import { pathToFileURL } from "node:url";

export interface PromptRequest {
  message: string;
  modal: boolean;
  items: string[];
}

export type PromptHandler = (req: PromptRequest) => Promise<string | undefined>;

const configValues = new Map<string, unknown>();
const textDocuments: unknown[] = [];
const workspaceFoldersState: Array<{ uri: Uri; name: string; index: number }> = [];
const diagnosticsMap = new Map<string, unknown[]>();

let activePromptHandler: PromptHandler | undefined;

export function setCliConfig(section: string, key: string, value: unknown): void {
  configValues.set(`${section}.${key}`, value);
}

export function setCliPromptHandler(handler: PromptHandler | undefined): void {
  activePromptHandler = handler;
}

export function createPromptHandler(options: {
  yes: boolean;
  isTTY: boolean;
  writeErr: (s: string) => void;
  ask?: (prompt: string) => Promise<string>;
}): PromptHandler {
  return async ({ message, items }) => {
    if (items.length === 0) {
      return undefined;
    }
    const approveItem = items.find((i) => !/^(deny|cancel|no)$/i.test(i)) ?? items[0];
    if (options.yes) {
      return approveItem;
    }
    if (!options.isTTY) {
      options.writeErr(
        `Denied (non-interactive terminal; pass --yes to auto-approve): ${message}\n`,
      );
      return undefined;
    }
    const promptText = `${message}\nOptions: ${items.join(" / ")}\nApprove? [y/N] `;
    let answer = "";
    if (options.ask) {
      answer = await options.ask(promptText);
    } else {
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      try {
        answer = await rl.question(promptText);
      } finally {
        rl.close();
      }
    }
    return /^y(es)?$/i.test(answer.trim()) ? approveItem : undefined;
  };
}

export class Uri {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
  readonly fsPath: string;

  private constructor(
    scheme: string,
    authority: string,
    uriPath: string,
    query: string,
    fragment: string,
    fsPath?: string,
  ) {
    this.scheme = scheme;
    this.authority = authority;
    this.path = uriPath;
    this.query = query;
    this.fragment = fragment;
    this.fsPath = fsPath ?? uriPath;
  }

  static file(filePath: string): Uri {
    const resolved = path.resolve(filePath);
    const url = pathToFileURL(resolved);
    return new Uri("file", "", url.pathname, "", "", resolved);
  }

  static parse(value: string): Uri {
    try {
      const url = new URL(value);
      const scheme = url.protocol.replace(/:$/, "");
      return new Uri(
        scheme,
        url.host,
        url.pathname,
        url.search.replace(/^\?/, ""),
        url.hash.replace(/^#/, ""),
        url.pathname,
      );
    } catch {
      return new Uri("file", "", value, "", "", value);
    }
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    return Uri.file(path.join(base.fsPath, ...segments));
  }

  toString(): string {
    if (this.scheme === "file") {
      return pathToFileURL(this.fsPath).toString();
    }
    const q = this.query ? `?${this.query}` : "";
    const f = this.fragment ? `#${this.fragment}` : "";
    return `${this.scheme}://${this.authority}${this.path}${q}${f}`;
  }
}

export class EventEmitter<T> {
  private readonly listeners = new Set<(e: T) => unknown>();

  readonly event = (listener: (e: T) => unknown) => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };

  fire(data: T): void {
    for (const listener of [...this.listeners]) {
      listener(data);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;

  constructor(
    startLine: number | Position,
    startChar: number | Position,
    endLine?: number,
    endChar?: number,
  ) {
    if (startLine instanceof Position && startChar instanceof Position) {
      this.start = startLine;
      this.end = startChar;
    } else {
      this.start = new Position(Number(startLine), Number(startChar));
      this.end = new Position(Number(endLine ?? startLine), Number(endChar ?? startChar));
    }
  }
}

export class Location {
  constructor(
    readonly uri: Uri,
    readonly range: Range,
  ) {}
}

export class WorkspaceEdit {
  private readonly edits: Array<{ uri: Uri; range?: Range; newText?: string }> = [];

  replace(uri: Uri, range: Range, newText: string): void {
    this.edits.push({ uri, range, newText });
  }

  insert(uri: Uri, position: Position, newText: string): void {
    this.edits.push({ uri, range: new Range(position, position), newText });
  }

  entries(): Array<[Uri, Array<{ range?: Range; newText?: string }>]> {
    const grouped = new Map<
      string,
      { uri: Uri; list: Array<{ range?: Range; newText?: string }> }
    >();
    for (const e of this.edits) {
      const key = e.uri.toString();
      let entry = grouped.get(key);
      if (!entry) {
        entry = { uri: e.uri, list: [] };
        grouped.set(key, entry);
      }
      entry.list.push({ range: e.range, newText: e.newText });
    }
    return [...grouped.values()].map((g) => [g.uri, g.list]);
  }
}

export const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
} as const;

export const SymbolKind: Record<number, string> & Record<string, number | string> = {
  0: "File",
  1: "Module",
  2: "Namespace",
  3: "Package",
  4: "Class",
  5: "Method",
  6: "Property",
  7: "Field",
  8: "Constructor",
  9: "Enum",
  10: "Interface",
  11: "Function",
  12: "Variable",
  13: "Constant",
  File: 0,
  Module: 1,
  Namespace: 2,
  Package: 3,
  Class: 4,
  Method: 5,
  Property: 6,
  Field: 7,
  Constructor: 8,
  Enum: 9,
  Interface: 10,
  Function: 11,
  Variable: 12,
  Constant: 13,
};

export const ExtensionMode = {
  Production: 1,
  Development: 2,
  Test: 3,
} as const;

export const ConfigurationTarget = {
  Global: 1,
  Workspace: 2,
  WorkspaceFolder: 3,
} as const;

export const workspace = {
  get workspaceFolders() {
    return workspaceFoldersState.length > 0 ? [...workspaceFoldersState] : undefined;
  },
  set workspaceFolders(folders: Array<{ uri: Uri; name: string; index: number }> | undefined) {
    workspaceFoldersState.length = 0;
    if (folders) {
      workspaceFoldersState.push(...folders);
    }
  },
  get textDocuments() {
    return textDocuments;
  },
  getConfiguration(section = "") {
    return {
      get<T>(key: string, defaultValue?: T): T {
        const fullKey = section ? `${section}.${key}` : key;
        return configValues.has(fullKey) ? (configValues.get(fullKey) as T) : (defaultValue as T);
      },
      has(key: string): boolean {
        const fullKey = section ? `${section}.${key}` : key;
        return configValues.has(fullKey);
      },
      async update(key: string, value: unknown): Promise<void> {
        const fullKey = section ? `${section}.${key}` : key;
        if (value === undefined) {
          configValues.delete(fullKey);
        } else {
          configValues.set(fullKey, value);
        }
      },
    };
  },
  async openTextDocument(uriOrPath: Uri | string) {
    const uri = typeof uriOrPath === "string" ? Uri.file(uriOrPath) : uriOrPath;
    let content = "";
    try {
      content = fs.readFileSync(uri.fsPath, "utf8");
    } catch {
      content = "";
    }
    const lineCount = content ? content.split(/\r?\n/).length : 0;
    return {
      uri,
      fileName: uri.fsPath,
      isDirty: false,
      isUntitled: false,
      getText: () => content,
      save: async () => true,
      lineCount,
    };
  },
  registerTextDocumentContentProvider() {
    return { dispose() {} };
  },
  async applyEdit(): Promise<boolean> {
    return false;
  },
};

function handleMessage(
  message: string,
  optionsOrItem?: unknown,
  ...rest: unknown[]
): Promise<string | undefined> {
  let modal = false;
  const items: string[] = [];
  if (optionsOrItem && typeof optionsOrItem === "object" && !Array.isArray(optionsOrItem)) {
    modal = Boolean((optionsOrItem as { modal?: boolean }).modal);
  } else if (typeof optionsOrItem === "string") {
    items.push(optionsOrItem);
  }
  for (const item of rest) {
    if (typeof item === "string") {
      items.push(item);
    }
  }
  if (!activePromptHandler || items.length === 0) {
    return Promise.resolve(undefined);
  }
  return activePromptHandler({ message, modal, items });
}

export const window = {
  showWarningMessage: handleMessage,
  showInformationMessage: handleMessage,
  showErrorMessage: handleMessage,
  createOutputChannel() {
    return {
      append() {},
      appendLine() {},
      clear() {},
      show() {},
      hide() {},
      dispose() {},
    };
  },
  tabGroups: {
    all: [] as Array<{ tabs: unknown[] }>,
    async close(): Promise<boolean> {
      return true;
    },
  },
};

const diagnosticsEmitter = new EventEmitter<{ uris: Uri[] }>();

export const languages = {
  getDiagnostics(uri?: Uri) {
    if (uri) {
      return diagnosticsMap.get(uri.toString()) ?? [];
    }
    return [...diagnosticsMap.entries()].map(([u, d]) => [Uri.parse(u), d]);
  },
  onDidChangeDiagnostics: diagnosticsEmitter.event,
};

export const commands = {
  async executeCommand(): Promise<unknown> {
    return undefined;
  },
  registerCommand() {
    return { dispose() {} };
  },
};

export function createCliExtensionContext(storageDir: string) {
  const secretStore = new Map<string, string>();
  const globalStore = new Map<string, unknown>();
  const workspaceStore = new Map<string, unknown>();
  const secretEmitter = new EventEmitter<{ key: string }>();

  return {
    subscriptions: [] as Array<{ dispose(): void }>,
    extensionMode: ExtensionMode.Production,
    extensionUri: Uri.file(storageDir),
    globalStorageUri: Uri.file(storageDir),
    storageUri: Uri.file(storageDir),
    secrets: {
      onDidChange: secretEmitter.event,
      async get(key: string) {
        return secretStore.get(key);
      },
      async store(key: string, value: string) {
        secretStore.set(key, value);
        secretEmitter.fire({ key });
      },
      async delete(key: string) {
        secretStore.delete(key);
        secretEmitter.fire({ key });
      },
    },
    globalState: {
      keys: () => [...globalStore.keys()],
      get<T>(key: string, defaultValue?: T): T {
        return globalStore.has(key) ? (globalStore.get(key) as T) : (defaultValue as T);
      },
      async update(key: string, value: unknown) {
        if (value === undefined) {
          globalStore.delete(key);
        } else {
          globalStore.set(key, value);
        }
      },
      setKeysForSync() {},
    },
    workspaceState: {
      keys: () => [...workspaceStore.keys()],
      get<T>(key: string, defaultValue?: T): T {
        return workspaceStore.has(key) ? (workspaceStore.get(key) as T) : (defaultValue as T);
      },
      async update(key: string, value: unknown) {
        if (value === undefined) {
          workspaceStore.delete(key);
        } else {
          workspaceStore.set(key, value);
        }
      },
    },
  };
}
