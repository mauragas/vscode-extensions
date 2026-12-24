'use strict';

// Portable smoke-test launcher (no POSIX-only NODE_PATH=... env assignment):
// resolves the `vscode` mock via NODE_PATH programmatically and opts in to
// the extension's gated __test exports before loading the smoke test.
process.env.VSCODE_EXTENSION_TEST_HELPERS = '1';

const path = require('node:path');
const Module = require('node:module');

const mocksDirectoryPath = path.join(__dirname, 'mocks');
process.env.NODE_PATH = process.env.NODE_PATH
    ? `${mocksDirectoryPath}${path.delimiter}${process.env.NODE_PATH}`
    : mocksDirectoryPath;
Module.globalPaths.push(mocksDirectoryPath);
Module._initPaths();

require('./extension-smoke-test.js');
