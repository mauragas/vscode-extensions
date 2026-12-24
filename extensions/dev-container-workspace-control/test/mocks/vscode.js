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
    this.listeners = new Set();
    this.isDisposed = false;
    this.event = (listener) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
  }

  fire(data) {
    if (this.isDisposed) {
      return;
    }

    for (const listener of [...this.listeners]) {
      listener(data);
    }
  }

  dispose() {
    this.isDisposed = true;
    this.listeners.clear();
  }
}

const registeredCommands = [];
const registeredTools = [];
const registeredTaskProviders = [];
const executedCommands = [];
const outputLines = [];

function resetTestState() {
  registeredCommands.length = 0;
  registeredTools.length = 0;
  registeredTaskProviders.length = 0;
  executedCommands.length = 0;
  outputLines.length = 0;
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
    createOutputChannel: () => ({
      appendLine: (line) => outputLines.push(line),
      dispose: () => undefined,
    }),
    showQuickPick: async () => undefined,
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
  },
  commands: {
    executeCommand: async (command, ...args) => {
      executedCommands.push({ command, args });
      return undefined;
    },
    getCommands: async () => [],
    registerCommand: (command, callback) => {
      const registration = { command, callback };
      registeredCommands.push(registration);
      return {
        dispose: () => {
          const index = registeredCommands.indexOf(registration);

          if (index >= 0) {
            registeredCommands.splice(index, 1);
          }
        },
      };
    },
  },
  debug: {
    startDebugging: async () => true,
  },
  env: { remoteName: 'dev-container' },
  extensions: { getExtension: () => undefined },
  lm: {
    registerTool: (name, tool) => {
      const registration = { name, tool };
      registeredTools.push(registration);
      return {
        dispose: () => {
          const index = registeredTools.indexOf(registration);

          if (index >= 0) {
            registeredTools.splice(index, 1);
          }
        },
      };
    },
  },
  tasks: {
    registerTaskProvider: (type, provider) => {
      const registration = { type, provider };
      registeredTaskProviders.push(registration);
      return {
        dispose: () => {
          const index = registeredTaskProviders.indexOf(registration);

          if (index >= 0) {
            registeredTaskProviders.splice(index, 1);
          }
        },
      };
    },
  },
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
  __test: {
    executedCommands,
    outputLines,
    registeredCommands,
    registeredTaskProviders,
    registeredTools,
    resetTestState,
  },
};
