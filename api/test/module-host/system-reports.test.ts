import { afterEach, describe, expect, it } from 'vitest';
import { registerModuleTicketProjects } from '../../src/module-host/load.js';
import { addSystemReports, systemReportTo } from '../../src/module-host/system-reports.js';
import type { HestiaModule, ModuleSystemReport } from '../../src/module-host/types.js';

// A module's report of a problem in Hestia itself goes to the module that
// keeps tickets (the ledger's systemReport); none: null, the reporter keeps
// to its own files.

const removers: (() => void)[] = [];
afterEach(() => { while (removers.length) removers.pop()!(); });

const REPORT: ModuleSystemReport = { module: 'notice-log', key: 'k', title: 't', criterion: 'c', text: 'x', mayOpen: true };

describe('systemReportTo', () => {
  it('is null with no module keeping tickets', async () => {
    expect(await systemReportTo(REPORT)).toBeNull();
  });

  it('takes the first answer only', async () => {
    removers.push(addSystemReports(async () => ({ action: 'none', item: null })), addSystemReports(async () => ({ action: 'opened', item: 'x' })));
    expect(await systemReportTo(REPORT)).toEqual({ action: 'none', item: null });
  });

  // Last: what load.ts registers stays registered.
  it('hands the report to the module registered with a systemReport', async () => {
    const heard: ModuleSystemReport[] = [];
    const ledger: HestiaModule = { id: 'ledger', capabilities: [], routes: [], async systemReport(report) { heard.push(report); return { action: 'opened', item: 'i1' }; } };
    registerModuleTicketProjects([ledger]);
    expect(await systemReportTo(REPORT)).toEqual({ action: 'opened', item: 'i1' });
    expect(heard).toEqual([REPORT]);
  });
});
