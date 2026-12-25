import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';
import rule from '../../eslint/no-hand-atomic-write.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: 'module' } });

tester.run('no-hand-atomic-write', rule, {
  valid: [
    // The package's writes.
    { code: "await writeFileAtomic(file, data, { mode: 0o600 }); writeFileAtomicSync(file, data);" },
    { code: "await writeFileAtomicWith(file, async (handle) => { await handle.write('[]'); });" },
    // Moving something already there: a log turned over, an upload put in place, a folder set aside.
    { code: "await rename(LOG, `${LOG}.1`);" },
    { code: "await rename(file.path, target);" },
    { code: "await rename(dir, aside); await rename(aside, dir);" },
    // Writing one file and moving another.
    { code: "await writeFile(file, data); await rename(other, file);" },
  ],
  invalid: [
    { code: "const temp = `${file}.tmp`; await writeFile(temp, data); await rename(temp, file);", errors: [{ messageId: 'handWritten' }] },
    { code: "fs.writeFileSync(temp, json, { mode: 0o600 }); fs.renameSync(temp, file);", errors: [{ messageId: 'handWritten' }] },
    { code: "writeFileSync(temporary, id); renameSync(temporary, file);", errors: [{ messageId: 'handWritten' }] },
    // Written in pieces through a handle.
    { code: "const handle = await open(temporary, 'w'); await handle.write(x); await handle.close(); await rename(temporary, file);", errors: [{ messageId: 'handWritten' }] },
    { code: "const h = await fsp.open(temp, flags, mode); await h.close(); await ops.rename(temp, file);", errors: [{ messageId: 'handWritten' }] },
  ],
});
