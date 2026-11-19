// A computer deck in an env set: its member line carries no form (`form=-`), so agents and apps
// from 0.4, which read only phone, tablet or -, read the file unchanged. Phones and tablets keep theirs.
import '../native';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { verifyEnvFile } from '../../src/envcore';
import * as fakes from '../env/fakes';

afterEach(fakes.disposeAll);

/** The form field of the owner's member line in the set file the device made. */
async function ownerFormWritten(deviceForm: 'phone' | 'tablet' | 'computer' | null): Promise<{ field: string; text: string }> {
  const r = await fakes.rig({ seed: `form-${deviceForm}`, deviceForm });
  const setId = await fakes.createdSet(r);
  const text = r.agent.sets.get(setId)!.text;
  const line = text.split('\n').find((l) => l.startsWith('@member '))!;
  return { field: line.split(' ')[3]!, text };
}

describe('the form a device writes into an env set', () => {
  it('a phone and a tablet write their own, as before', async () => {
    assert.equal((await ownerFormWritten('phone')).field, 'form=phone');
    assert.equal((await ownerFormWritten('tablet')).field, 'form=tablet');
  });

  it('a computer deck writes none, and the file reads as a 0.4 file', async () => {
    const { field, text } = await ownerFormWritten('computer');
    assert.equal(field, 'form=-');
    const read = verifyEnvFile(text, null);
    assert.ok(read.ok);
    assert.equal(read.set.owner.form, null);
  });

  it('a computer deck asking to join sends no form', async () => {
    const owner = await fakes.rig({ seed: 'form-owner' });
    const setId = await fakes.createdSet(owner);
    const deck = await fakes.rig({ seed: 'form-deck', deviceForm: 'computer' });
    deck.agent.put(setId, 'acme-api', owner.agent.sets.get(setId)!.text);
    await deck.engine.sync();
    fakes.ask(deck, fakes.joinKeysRequest(deck.agent, 'jk-deck', setId));
    await deck.engine.answer('jk-deck', 'approve');
    const answer = deck.agent.answers.get('jk-deck');
    assert.equal(answer?.kind, 'join-keys');
    assert.equal(answer?.kind === 'join-keys' ? answer.request.form : undefined, null);
  });
});
