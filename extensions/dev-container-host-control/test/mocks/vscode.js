const assert = require('node:assert/strict');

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

class TreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

class ThemeIcon {
  constructor(identifier) {
    this.id = identifier;
  }
}

const registeredCommands = [];
const executedCommands = [];
const quickPickCalls = [];
const inputBoxCalls = [];
const informationMessages = [];
const warningMessages = [];
const errorMessages = [];
const outputLines = [];
const quickPickSelections = [];
const inputBoxSelections = [];
const warningMessageSelections = [];
let workspaceFolders = [];

function resetTestState() {
  registeredCommands.length = 0;
  executedCommands.length = 0;
  quickPickCalls.length = 0;
  inputBoxCalls.length = 0;
  informationMessages.length = 0;
  warningMessages.length = 0;
  errorMessages.length = 0;
  outputLines.length = 0;
  quickPickSelections.length = 0;
  inputBoxSelections.length = 0;
  warningMessageSelections.length = 0;
  workspaceFolders = [];
}

function resolveSelection(selection, items, options) {
  if (typeof selection === 'function') {
    return selection(items, options);
  }

  if (typeof selection === 'string') {
    return items.find((item) => item.label === selection
      || item.detail === selection
      || item.worktreePath === selection);
  }

  return selection;
}

function setWorkspaceFolders(folders) {
  workspaceFolders = folders;
}

function queueQuickPickSelection(selection) {
  quickPickSelections.push(selection);
}

function queueInputBoxSelection(selection) {
  inputBoxSelections.push(selection);
}

function queueWarningMessageSelection(selection) {
  warningMessageSelections.push(selection);
}

module.exports = {
  workspace: {
    isTrusted: true,
    get workspaceFolders() {
      return workspaceFolders;
    },
    getConfiguration: () => ({ get: (unusedSettingName, defaultValue) => defaultValue }),
    fs: {
      readFile: async () => Buffer.from('{}', 'utf8'),
      writeFile: async () => undefined,
    },
    openTextDocument: async () => ({}),
  },
  window: {
    createOutputChannel: () => ({ appendLine: (line) => outputLines.push(line), dispose: () => undefined }),
    createTreeView: () => ({ dispose: () => undefined }),
    createStatusBarItem: () => ({ show: () => undefined, dispose: () => undefined }),
    showQuickPick: async (items, options = {}) => {
      const resolvedItems = await items;
      quickPickCalls.push({ items: resolvedItems, options });
      return resolveSelection(quickPickSelections.shift(), resolvedItems, options);
    },
    showInputBox: async (options = {}) => {
      inputBoxCalls.push(options);
      const selection = inputBoxSelections.shift();
      const value = typeof selection === 'function' ? selection(options) : selection;

      if (typeof options.validateInput === 'function' && typeof value === 'string') {
        const validationMessage = await options.validateInput(value);

        if (validationMessage) {
          assert.fail(`Unexpected invalid input in test: ${validationMessage}`);
        }
      }

      return value;
    },
    showOpenDialog: async () => undefined,
    showErrorMessage: async (message) => {
      errorMessages.push(message);
      return undefined;
    },
    showInformationMessage: async (message) => {
      informationMessages.push(message);
      return undefined;
    },
    showWarningMessage: async (message, ...items) => {
      warningMessages.push({ message, items });
      return warningMessageSelections.shift();
    },
    showTextDocument: async () => undefined,
    withProgress: async (unusedOptions, task) => task({ report: () => undefined }),
  },
  commands: {
    executeCommand: async (command, ...args) => {
      executedCommands.push({ command, args });
      return undefined;
    },
    registerCommand: (command, callback) => {
      const commandRegistration = { command, callback };
      registeredCommands.push(commandRegistration);

      return {
        dispose: () => {
          const commandIndex = registeredCommands.indexOf(commandRegistration);

          if (commandIndex >= 0) {
            registeredCommands.splice(commandIndex, 1);
          }
        },
      };
    },
  },
  env: { remoteName: undefined },
  lm: { registerTool: () => ({ dispose: () => undefined }) },
  Uri: {
    file: (filePath) => ({
      fsPath: filePath,
      scheme: 'file',
      toString: () => filePath,
      path: filePath,
    }),
    joinPath: (root, ...segments) => ({
      fsPath: [root.fsPath, ...segments].join('/'),
      scheme: root.scheme ?? 'file',
      toString: () => [root.fsPath, ...segments].join('/'),
      path: [root.fsPath, ...segments].join('/'),
    }),
  },
  StatusBarAlignment: { Right: 2 },
  ProgressLocation: { Notification: 15 },
  TreeItemCollapsibleState: { None: 0, Expanded: 2 },
  MarkdownString,
  LanguageModelToolResult,
  LanguageModelTextPart,
  LanguageModelDataPart: { json: (value) => ({ value }) },
  EventEmitter,
  TreeItem,
  ThemeIcon,
  __test: {
    errorMessages,
    executedCommands,
    informationMessages,
    inputBoxCalls,
    outputLines,
    quickPickCalls,
    registeredCommands,
    queueInputBoxSelection,
    queueQuickPickSelection,
    queueWarningMessageSelection,
    resetTestState,
    setWorkspaceFolders,
    warningMessages,
  },
};
