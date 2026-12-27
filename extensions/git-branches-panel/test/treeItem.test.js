const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

function loadTreeItemModule() {
  const vscodeMock = {
    TreeItem: class TreeItem {
      constructor(label, collapsibleState) {
        this.label = label;
        this.collapsibleState = collapsibleState;
      }
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class ThemeIcon {
      constructor(id) {
        this.id = id;
      }
    },
    Uri: {
      file: (fsPath) => ({ fsPath }),
    },
    MarkdownString: class MarkdownString {
      constructor(value) {
        this.value = value;
      }
    },
  };

  const modulePath = require.resolve('../out/treeItem.js');
  delete require.cache[modulePath];

  const originalLoad = Module._load;
  Module._load = function mockLoad(request, parent, isMain) {
    if (request === 'vscode') {
      return vscodeMock;
    }

    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return require('../out/treeItem.js');
  } finally {
    Module._load = originalLoad;
  }
}

const { BranchTreeItem, toIconPath } = loadTreeItemModule();

test('toIconPath maps a light/dark descriptor pair to matching resource URIs', () => {
  const iconPath = toIconPath({
    lightResourcePath: 'branch-current-light.svg',
    darkResourcePath: 'branch-current-dark.svg',
  });

  assert.equal(iconPath.light.fsPath, path.join(__dirname, '..', 'resources', 'branch-current-light.svg'));
  assert.equal(iconPath.dark.fsPath, path.join(__dirname, '..', 'resources', 'branch-current-dark.svg'));
});

test('toIconPath rejects a descriptor with only one of the light/dark pair', () => {
  assert.throws(
    () => toIconPath({ lightResourcePath: 'branch-current-light.svg' }),
    /must define both lightResourcePath and darkResourcePath/
  );
  assert.throws(
    () => toIconPath({ darkResourcePath: 'branch-current-dark.svg' }),
    /must define both lightResourcePath and darkResourcePath/
  );
});

test('toIconPath maps a single resource path and a theme icon id', () => {
  assert.equal(
    toIconPath({ resourcePath: 'star.svg' }).fsPath,
    path.join(__dirname, '..', 'resources', 'star.svg')
  );
  assert.equal(toIconPath({ id: 'git-branch' }).id, 'git-branch');
});

test('toIconPath returns undefined for an icon-less descriptor', () => {
  assert.equal(toIconPath({}), undefined);
});

test('BranchTreeItem renders an empty-section placeholder without an icon or command', () => {
  const item = new BranchTreeItem({
    kind: 'empty',
    label: 'No tags',
    path: 'empty:tag',
    scope: 'tag',
    repoRoot: '/repo',
  });

  assert.equal(item.label, 'No tags');
  assert.equal(item.contextValue, 'emptySectionItem');
  assert.equal(item.iconPath, undefined);
  assert.equal(item.command, undefined);
  assert.equal(item.branchInfo, undefined);
});
