const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const packDirectoryPath = path.join(__dirname, '..');
const extensionsDirectoryPath = path.join(packDirectoryPath, '..');
const pack = JSON.parse(fs.readFileSync(path.join(packDirectoryPath, 'package.json'), 'utf8'));

function readMemberManifest(memberDirectoryName) {
    return JSON.parse(fs.readFileSync(path.join(extensionsDirectoryPath, memberDirectoryName, 'package.json'), 'utf8'));
}

const members = [
    readMemberManifest('dev-container-host-control'),
    readMemberManifest('dev-container-workspace-control')
];
const expectedExtensionPack = members.map((member) => `${member.publisher}.${member.name}`).sort();

// The pack must reference exactly the sibling companion manifests, under the
// same publisher, and stay manifest-only (no entry point or contributions).
assert.deepEqual([...pack.extensionPack].sort(), expectedExtensionPack);
assert.ok(pack.categories.includes('Extension Packs'), 'pack must use the Extension Packs category');
assert.ok(members.every((member) => member.publisher === pack.publisher), 'pack publisher must match its members');
assert.ok(members.every((member) => member.engines.vscode === pack.engines.vscode), 'pack engine range must match its members');
assert.equal(pack.main, undefined, 'extension packs must not ship an entry point');
assert.equal(pack.contributes, undefined, 'extension packs must not contribute features');

console.log(`dev-container-control-pack bundles: ${expectedExtensionPack.join(', ')}`);
