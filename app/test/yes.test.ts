import './native';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import * as SecureStore from 'expo-secure-store';
import { canSayYes, thisPhone, yesPhone } from '../src/yes/phone';
import { answerText, inWords, joinText, openText, readYes, type YesError, yesLink } from '../src/yes/yes';

/** A stand-in for Groundwork that checks every signature with Node's own crypto, not with the library the app signs with. */
interface Seen {
  path: string;
  body: Record<string, never> & { phone: string; at: number; sig: string; key: string; code: string; name: string; app: string; ask: string; number: number | null };
}
const CODE = 'ABCDEFGHJKMN';
const seen: Seen[] = [];
const ask = { id: 'ask-1', ip: '203.0.113.7', device: 'Chrome on Windows', near: 'new' as const, times: 2, left: 100_000 };
let server: Server;
let at = '';
let key = '';
let admitted = false;
let answered: number | null | undefined;

const ok = (text: string, sig: string): boolean =>
  verify(null, Buffer.from(text), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(sig, 'base64url'));

function answer({ path, body: b }: Seen): [number, unknown] {
  const refuse = (status: number, code: string): [number, unknown] => [status, { error: { code, message: code } }];
  if (path === '/api/yes/phone') {
    key = b.key;
    if (b.code !== CODE || !ok(joinText(b.code, b.key, b.name, b.app), b.sig)) return refuse(404, 'bad_code');
    return [200, { id: 'phone-1', who: 'Ada Green', email: 'ada@example.test', check: '4719' }];
  }
  if (path === '/api/yes/open') {
    if (!ok(openText(b.phone, b.at), b.sig)) return refuse(401, 'bad_sign');
    const who = { who: 'Ada Green', email: 'ada@example.test' };
    return [200, admitted ? { ...who, state: 'on', asks: answered === undefined ? [ask] : [] } : { ...who, state: 'waiting', check: '4719' }];
  }
  if (path === '/api/yes/answer') {
    if (!ok(answerText(b.phone, ask, b.number), b.sig)) return refuse(401, 'bad_sign');
    answered = b.number;
    return b.number === null || b.number === 47 ? [200, { ok: true }] : refuse(422, 'wrong_number');
  }
  return refuse(410, 'gone');
}

before(async () => {
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      const one = { path: req.url ?? '', body: JSON.parse(text) } as Seen;
      seen.push(one);
      const [status, body] = answer(one);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

describe('saying yes to a sign-in to Groundwork', () => {
  it('is for the apps, not for the web build', () => assert.equal(canSayYes, true));

  it('reads only what the page of Groundwork shows', () => {
    assert.deepEqual(readYes(yesLink('https://work.example.test', CODE)), { at: 'https://work.example.test', code: CODE });
    assert.equal(readYes('otpauth://totp/x?secret=ABCDEFGHJKMN'), null);
    assert.equal(readYes(yesLink('http://work.example.test', CODE)), null);
  });

  it('adds an account with a key of its own, which waits until the page has said yes', async () => {
    const door = await yesPhone.add(yesLink(at, CODE), thisPhone());
    assert.equal(door.state, 'waiting');
    assert.equal(door.check, '4719');
    assert.equal(seen[0]!.body.name, 'Test phone');
    assert.equal(seen[0]!.body.app, 'AuthDeck');
    assert.equal((await yesPhone.look()).asks.length, 0);
    admitted = true;
    assert.equal((await yesPhone.look()).doors[0]!.state, 'on');
  });

  it('shows where a request comes from and signs the number', async () => {
    const [request] = (await yesPhone.look()).asks;
    assert.ok(request);
    const words = inWords(request);
    assert.equal(words.device, 'Chrome on Windows');
    assert.match(words.place, /^203\.0\.113\.7, new for your account$/);
    assert.match(words.warn, /asked 2 times/);
    await yesPhone.yes(request, '47');
    assert.equal(answered, 47);
    await assert.rejects(yesPhone.yes(request, '48'), (e: YesError) => e.why === 'number');
    await yesPhone.no(request);
    assert.equal(answered, null);
  });

  it('keeps the key in secure storage and says it to nobody', async () => {
    const kept = JSON.parse((await SecureStore.getItemAsync('authdeck_yes_v1'))!) as { secret: string }[];
    assert.equal(kept[0]!.secret.length, 43);
    assert.ok(!JSON.stringify(seen).includes(kept[0]!.secret));
    assert.ok(!JSON.stringify([await yesPhone.doors(), await yesPhone.look()]).includes(kept[0]!.secret));
    await yesPhone.forget('phone-1');
    assert.equal(await SecureStore.getItemAsync('authdeck_yes_v1'), '[]');
  });
});
