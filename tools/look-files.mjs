/**
 * The parts of the look that belong to file transfer. It runs only in the phone apps, so these parts
 * open a build of their own, in which made-up transfers and a made-up computer stand in for the phone's
 * native module (app/src/transfer/samples.ts). `h` is what try-look.mjs lends them.
 */
import fs from 'node:fs';
import path from 'node:path';

export function filesParts(h) {
  const { PATIENCE, work } = h;
  const LONG_NAME = 'Meeting recording';
  // Long names end in dots by design; their ending stays.
  const quiet = { cut: [/^Meeting recording/, /^quarterly-report/, /^Screen Recording/, /^IMG|^PXL/, /^a file with/] };

  const shot = (t, name) => t.openFiles(`?shot=${name}&cw=${t.scheme}`);
  const drive = (t, run, arg) => t.page.evaluate(run, arg);
  const asked = (t) => drive(t, () => window.lookTransfers.asked);
  /** The row of a file, by what its cross is called. */
  const track = (t, file) => t.page.getByRole('progressbar', { name: new RegExp(`^${file}`) }).first();
  const lineColour = (t, file) => track(t, file).evaluate((e) => getComputedStyle(e.firstElementChild.firstElementChild).backgroundColor);

  return {
    async 'files list'(t) {
      await shot(t, 'transfers');
      await t.reads('Transfers');
      // What it is, how big, how far and why it waits, in words, for each state there is.
      for (const words of [
        '1.1 GB of 1.8 GB',
        '39 MB/s',
        /s left$/,
        'Waiting for Workbench',
        'Paused at 13 MB of 42 MB',
        'Waiting for the network at 2 MB of 6 MB',
        /continues by itself when the connection is back/,
        'Paused by the system at 904 MB of 2.3 GB',
        'Saved as design-assets (1).zip',
        'Saved',
        'Sent, 184 KB',
        /^Couldn't reach Workbench/,
        /turned this transfer down/,
        /didn't fit on this phone/,
        'Cancelled',
      ]) await t.reads(words);
      await t.look('Transfers, every state', quiet);

      const [running, waiting, done, stopped] = [await lineColour(t, 'IMG_4031'), await lineColour(t, 'PXL_20261118_183210'), await lineColour(t, 'design-assets'), await lineColour(t, 'old-logo')];
      t.expect(running === waiting && running !== done && stopped !== done && stopped !== running, `the lines are ${running}, ${waiting}, ${done} and ${stopped}`);
      const height = await track(t, 'IMG_4031').evaluate((e) => e.getBoundingClientRect().height);
      t.expect(height > 0 && height <= 3, `the line of a transfer is ${height} high`);

      // The buttons do what they say.
      await drive(t, () => (window.lookTransfers.busy = false));
      await t.press('Pause IMG_4031.MOV');
      await t.reads('Paused at 1.1 GB of 1.8 GB');
      await t.press('Resume IMG_4031.MOV');
      await t.button('Pause IMG_4031.MOV').waitFor({ timeout: PATIENCE });
      await t.press('Try again PXL_20261118_183544.jpg');
      await t.gone(/^Couldn't reach Workbench/);
      const id = await drive(t, () => window.lookTransfers.records[0].transferId);
      await drive(t, (transferId) => window.lookTransfers.emit('onProgress', { transferId, bytesDone: 1_839_000_000, bytesTotal: 1_840_000_000, bytesPerSecond: 40_000_000 }), id);
      await t.reads('1 s left');
      await drive(t, (transferId) => window.lookTransfers.emit('onDone', { transferId, size: 1_840_000_000 }), id);
      await t.reads('Sent, 1.8 GB');
      t.expect((await lineColour(t, 'IMG_4031')) === done, 'the line does not turn green when a file is sent');
      await t.press('Cancel field-notes.md');
      await t.reads('Cancelled');
      await t.press('Remove old-logo.svg');
      await t.page.getByRole('button', { name: 'Remove old-logo.svg' }).waitFor({ state: 'detached', timeout: PATIENCE });
      await t.press('Clear finished');
      await t.gone('Saved as design-assets (1).zip');
      await t.gone(new RegExp(`^${LONG_NAME}`));
      await t.reads('Paused at 13 MB of 42 MB');
      await t.look('Transfers, cleared', quiet);

      await shot(t, 'transfers-empty');
      await t.reads('Nothing sent or received yet');
      await t.look('Transfers, none');

      await shot(t, 'transfers-many');
      await t.reads('Waiting to start');
      await t.look('Transfers, many at once', quiet);
      t.expect((await t.page.getByRole('progressbar').count()) === 3, `${await t.page.getByRole('progressbar').count()} files run at a time`);
      await t.press(/^Cancel PXL_20261124/, 'button', false);
      await t.page.getByRole('button', { name: /^Cancel PXL_20261124/ }).waitFor({ state: 'detached', timeout: PATIENCE });
    },

    async 'files incoming'(t) {
      await shot(t, 'incoming-one');
      await t.reads(/^Workbench wants to send you/);
      await t.look('One file comes in', quiet);
      await t.press('Save');
      await t.gone('Incoming file');
      t.expect((await asked(t)).some((line) => line.startsWith('download Screen Recording')), 'Save did not start the download');
      // The sign in the header while something runs, and the list behind it.
      const sign = t.page.getByRole('button', { name: /^Transfers: 1 file moving/ }).filter({ visible: true }).last();
      await sign.waitFor({ timeout: PATIENCE });
      await t.look('The sign that a file is moving', { cut: [/./] });
      await sign.click();
      await t.reads('From Workbench');
      await t.look('One file on its way', quiet);

      await shot(t, 'incoming-many');
      await t.reads('Incoming files');
      await t.look('Several files come in', quiet);
      await t.press('Decline invoice-0193.pdf');
      await t.page.getByRole('button', { name: 'Decline invoice-0193.pdf' }).waitFor({ state: 'detached', timeout: PATIENCE });
      await drive(t, () => (window.lookTransfers.phoneFull = true));
      await t.press('Save build-arm64.apk');
      await t.reads(/^build-arm64\.apk didn't fit on this phone/);
      await t.look('A file that does not fit on the phone', quiet);
      await t.press('Close');
      await t.settle();

      await shot(t, 'transfers-offers');
      await t.reads('Waiting for you');
      await t.look('Offers in the list', quiet);
    },

    async 'files share'(t) {
      await shot(t, 'share');
      await t.reads('Send to Workbench');
      await t.look('Shared from another app', quiet);
      await t.press('Send');
      await t.gone('Send to Workbench');
      t.expect((await asked(t)).filter((line) => line.startsWith('upload ')).length === 2, 'Send did not start both files');

      await shot(t, 'share');
      await t.reads('Send to Workbench');
      await drive(t, () => (window.lookTransfers.full = true));
      await t.press('Send');
      await t.reads(/doesn't have room for 2 of the files/);
      await t.look('No room on the computer', { cut: [/./] });

      for (const [name, words] of [['share-offline', /isn't connected/], ['share-old-agent', /without file transfer/], ['share-no-computer', /Pair a computer first/]]) {
        await shot(t, name);
        await t.reads(words);
        t.expect((await t.button('Send').getAttribute('aria-disabled')) === 'true', `${name}: Send can be pressed`);
        await t.look(`Shared: ${name}`, quiet);
        await t.press('Cancel');
        await t.gone(words);
      }
    },

    /** Choosing files on the device, and the files part of the computer's sheet. */
    async 'files choosing'(t) {
      const folder = fs.mkdtempSync(path.join(work, 'chosen-'));
      const names = ['notes.txt', `a file with a name that is much too long for one line on any phone, and then some more ${'words '.repeat(8)}end.pdf`];
      const chosen = names.map((name) => {
        const file = path.join(folder, name);
        fs.writeFileSync(file, 'made up for the look\n'.repeat(200));
        return file;
      });
      await shot(t, 'computer');
      await t.reads('Send files to Workbench');
      await t.look('Files of a computer');
      const chooser = t.page.waitForEvent('filechooser');
      await t.press('Files');
      await (await chooser).setFiles(chosen);
      await t.button('Transfers (2 moving)').waitFor({ timeout: PATIENCE });
      await t.look('Files of a computer, two moving');
      await t.press('Transfers (2 moving)');
      await t.reads('To Workbench');
      await t.look('The chosen files', quiet);
      // The end of a long name stays in sight.
      const ending = await t.page.getByText(/end\.pdf$/).filter({ visible: true }).first().boundingBox();
      t.expect(ending !== null && ending.x + ending.width <= t.width, 'the end of a long name is out of sight');
      await t.closeSheet();

      const auto = t.page.getByRole('switch', { name: 'Save files from Workbench without asking' });
      await auto.click();
      await t.page.waitForFunction(() => JSON.parse(localStorage.getItem('authdeck.transfers.v1') ?? '{}').autoSave?.length === 1, null, { timeout: PATIENCE });
      await t.look('Files are saved without asking');
    },
  };
}
