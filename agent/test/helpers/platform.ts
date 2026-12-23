/** Options for a test that needs what only Unix has; the reason shows in the test report. */
export const unixOnly = (needs: string): { skip: string | false } => ({ skip: process.platform === 'win32' && `needs ${needs}` });
