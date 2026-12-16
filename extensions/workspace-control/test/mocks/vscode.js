class MarkdownString {
  constructor(value = '') {
    this.value = value;
  }

  appendMarkdown(value) {
    this.value += value;
  }

  appendCodeblock(value, language) {
    this.value += `\n\n\`\`\`${language}\n${value}\n\`\`\``;
  }
}

class LanguageModelToolResult {
  constructor(parts) {
    this.parts = parts;
  }
}

class LanguageModelTextPart {
  constructor(value) {
    this.value = value;
  }
}

class EventEmitter {
  constructor() {
    this.event = () => undefined;
  }

  fire() {
    return undefined;
  }

  dispose() {
    return undefined;
  }
}

class Task {}
class CustomExecution {}
class TabInputText {}
class TabInputTextDiff {}
class TabInputCustom {}
class TabInputWebview {}
class TabInputNotebook {}
class TabInputNotebookDiff {}
class TabInputTerminal {}

module.exports = {
  workspace: {
    workspaceFolders: [],
    getConfiguration: () => ({ get: () => undefined }),
    isTrusted: true,
    onDidGrantWorkspaceTrust: () => ({ dispose: () => undefined }),
  },
  window: {
    tabGroups: {
      all: [],
      close: async () => true,
      onDidChangeTabs: () => ({ dispose: () => undefined }),
      onDidChangeTabGroups: () => ({ dispose: () => undefined }),
    },
    createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
    showQuickPick: async () => undefined,
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
  },
  commands: {
    executeCommand: async () => undefined,
    getCommands: async () => [],
    registerCommand: () => ({ dispose: () => undefined }),
  },
  debug: {
    startDebugging: async () => true,
  },
  env: { remoteName: 'dev-container' },
  extensions: { getExtension: () => undefined },
  lm: { registerTool: () => ({ dispose: () => undefined }) },
  tasks: { registerTaskProvider: () => ({ dispose: () => undefined }) },
  Uri: {
    file: (filePath) => ({ fsPath: filePath, scheme: 'file', toString: () => filePath }),
    joinPath: (root, ...segments) => ({ fsPath: [root.fsPath, ...segments].join('/') }),
    parse: (value) => ({ path: value, query: '', fragment: '' }),
  },
  TaskScope: { Workspace: 1 },
  MarkdownString,
  LanguageModelToolResult,
  LanguageModelTextPart,
  LanguageModelDataPart: { json: (value) => ({ value }) },
  EventEmitter,
  Task,
  CustomExecution,
  TabInputText,
  TabInputTextDiff,
  TabInputCustom,
  TabInputWebview,
  TabInputNotebook,
  TabInputNotebookDiff,
  TabInputTerminal,
};
