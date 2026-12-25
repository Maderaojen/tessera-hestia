// A file written whole goes through @maderaojen/json-file-store
// (writeFileAtomic, writeFileAtomicSync, writeFileAtomicWith for content
// written in pieces), not a temp file and a rename written out here: the
// temp name, the rename and the cleanup when a write fails are one rule
// in one place (Q-T1275, Q-T1283).
//
// Reported: a rename whose first argument is a variable this file also
// wrote to or opened (writeFile, writeFileSync, open, openSync, by name or
// as a property). Renames that move something already there (a log turned
// over, an upload put in place, a folder set aside) aren't written to
// first, so they pass.
//
// A write that does more than the package (checks nobody changed the file
// before the rename, fsyncs it) says why on an eslint-disable line.

const WRITES = new Set(['writeFile', 'writeFileSync', 'open', 'openSync']);
const RENAMES = new Set(['rename', 'renameSync']);

const calleeName = (node) => node.callee.type === 'Identifier' ? node.callee.name
  : node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' ? node.callee.property.name
  : null;

const firstIdentifier = (node) => node.arguments[0]?.type === 'Identifier' ? node.arguments[0].name : null;

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    messages: {
      handWritten: 'Write it with writeFileAtomic / writeFileAtomicSync / writeFileAtomicWith from @maderaojen/json-file-store instead of a temp file and a rename (eslint/no-hand-atomic-write.js).',
    },
    schema: [],
  },
  create(context) {
    const written = new Set();
    const renames = [];
    return {
      CallExpression(node) {
        const name = calleeName(node);
        const target = firstIdentifier(node);
        if (!name || !target) return;
        if (WRITES.has(name)) written.add(target);
        else if (RENAMES.has(name)) renames.push({ node, target });
      },
      'Program:exit'() {
        for (const { node, target } of renames) {
          if (written.has(target)) context.report({ node, messageId: 'handWritten' });
        }
      },
    };
  },
};

export default rule;
