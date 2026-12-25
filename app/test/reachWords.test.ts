/// <reference types="node" />
/**
 * What the pairing screens say when AuthDeck Agent isn't there. Each case goes from what the
 * connection gave (the messages Android and iOS put in it, or a real socket) to the words shown.
 */
import { Platform, nodeTcp } from './native';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { RequestError } from '../src/net/client';
import { askHello } from '../src/net/discovery';
import { type TcpTransport, setTcpTransport } from '../src/net/tcp';
import { type PairTarget, describePairError, pairByPin } from '../src/screens/pair/pairing';
import { GET_AGENT, NO_CODE, noAgentWords, notListedWords, stopTrustingWords } from '../src/screens/pair/reachWords';
import { type RawServer, LOOPBACK, rawServer } from './rawServer';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Device = require('expo-device') as { deviceType: number };
const PHONE = 1;
const TABLET = 2;

const ANDROID_REFUSED =
  'Could not connect to 192.168.1.5:47474: failed to connect to /192.168.1.5 (port 47474) from /192.168.1.8 (port 41000) after 3500ms: isConnected failed: ECONNREFUSED (Connection refused)';
const ANDROID_NO_ROUTE = 'Could not connect to 192.168.1.5:47474: failed to connect to /192.168.1.5 (port 47474) after 3500ms: isConnected failed: EHOSTUNREACH (No route to host)';
const ANDROID_TIMEOUT = 'Timed out after 3500 ms connecting to 192.168.1.5:47474';
const IOS_REFUSED = 'Could not connect to 192.168.1.5:47474: POSIXErrorCode(rawValue: 61): Connection refused';
const IOS_REFUSED_OLDER = 'Could not connect to 192.168.1.5:47474: POSIXErrorCode: Connection refused';
const IOS_NETWORK_DOWN = 'Could not connect to 192.168.1.5:47474: POSIXErrorCode(rawValue: 50): Network is down';
const IOS_TIMEOUT = 'Could not connect to 192.168.1.5:47474: timed out after 3500 ms';

const OPEN_IT = "The computer seems to be on, but AuthDeck Agent isn't open on it. Open it there, then try again.";
const SAME_WIFI = 'Check that AuthDeck Agent is open on it and that both devices are on the same Wi-Fi.';
const LOCAL_NETWORK = " In this device's Settings, AuthDeck must be on under Privacy & Security, Local Network.";
const PHONE_HOTSPOT = "\n\nStill nothing? Some routers keep devices apart. Connect the computer to this phone's hotspot, then scan the QR code AuthDeck Agent shows.";

const mac = (more: Partial<PairTarget> = {}): PairTarget => ({
  name: 'Studio Mac',
  platform: 'macos',
  hosts: ['192.168.1.5'],
  port: 47474,
  agentId: null,
  startedFrom: 'network',
  ...more,
});

/** A phone whose connections all fail with this message, by address if they differ. */
function failingWith(message: string | Record<string, string>): TcpTransport {
  return { connect: (host) => Promise.reject(new Error(typeof message === 'string' ? message : message[host])) };
}

async function wordsFor(target: PairTarget) {
  const error = await pairByPin(target, '123456').then(
    () => assert.fail('it paired'),
    (e: unknown) => e,
  );
  return describePairError(error, target);
}

async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((done) => server.listen(0, LOOPBACK, done));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

const servers: RawServer[] = [];
after(() => Promise.all(servers.map((s) => s.close())));

beforeEach(() => {
  Platform.OS = 'android';
  Device.deviceType = PHONE;
});
afterEach(() => setTcpTransport(nodeTcp));

describe('a computer that turns the connection away at once', () => {
  for (const [name, os, message] of [
    ['Android', 'android', ANDROID_REFUSED],
    ['iOS', 'ios', IOS_REFUSED],
    ['an older iOS', 'ios', IOS_REFUSED_OLDER],
  ] as const) {
    it(`is on with AuthDeck Agent closed, on ${name}`, async () => {
      Platform.OS = os;
      setTcpTransport(failingWith(message));
      assert.deepEqual(await wordsFor(mac()), { kind: 'unreachable', title: 'Could not reach Studio Mac.', detail: OPEN_IT });
    });
  }

  it('counts over other addresses of it that stay silent, in any order', async () => {
    setTcpTransport(failingWith({ '192.168.1.5': ANDROID_REFUSED, '100.101.102.103': ANDROID_TIMEOUT }));
    for (const hosts of [
      ['192.168.1.5', '100.101.102.103'],
      ['100.101.102.103', '192.168.1.5'],
    ]) assert.equal((await wordsFor(mac({ hosts }))).detail, OPEN_IT);
  });
});

describe('a computer nothing comes back from', () => {
  it('on Android: open, same Wi-Fi, then the hotspot; no firewall for a Mac or Linux', async () => {
    for (const message of [ANDROID_TIMEOUT, ANDROID_NO_ROUTE]) {
      setTcpTransport(failingWith(message));
      for (const platform of ['macos', 'linux'] as const) {
        assert.deepEqual(await wordsFor(mac({ platform })), { kind: 'unreachable', title: 'Could not reach Studio Mac.', detail: SAME_WIFI + PHONE_HOTSPOT });
      }
    }
  });

  it('names the firewall for Windows, and with a condition for a computer of unknown kind', async () => {
    setTcpTransport(failingWith(ANDROID_TIMEOUT));
    assert.equal((await wordsFor(mac({ platform: 'windows' }))).detail, `${SAME_WIFI} Also allow AuthDeck Agent in the Windows firewall.${PHONE_HOTSPOT}`);
    assert.equal((await wordsFor(mac({ platform: null }))).detail, `${SAME_WIFI} On a Windows computer, also allow AuthDeck Agent in the firewall.${PHONE_HOTSPOT}`);
  });

  it('on iOS also names the setting that keeps AuthDeck off the network', async () => {
    Platform.OS = 'ios';
    for (const message of [IOS_TIMEOUT, IOS_NETWORK_DOWN]) {
      setTcpTransport(failingWith(message));
      assert.equal((await wordsFor(mac())).detail, SAME_WIFI + LOCAL_NETWORK + PHONE_HOTSPOT);
    }
  });

  it('a tablet is not called a phone', async () => {
    Device.deviceType = TABLET;
    setTcpTransport(failingWith(ANDROID_TIMEOUT));
    const { detail } = await wordsFor(mac());
    assert.match(detail!, /Connect both devices to a phone's hotspot, then scan the QR code AuthDeck Agent shows\.$/);
  });

  it('a browser, which gives no reason and scans no code, gets words that hold either way', () => {
    Platform.OS = 'web';
    const { detail } = describePairError(new RequestError('offline', 'x'), mac());
    assert.ok(detail!.startsWith(SAME_WIFI));
    assert.match(detail!, /then type the new address AuthDeck Agent shows\.$/);
  });
});

describe('a computer that took the connection', () => {
  it('and ended it early: the connection broke off, no word of the Wi-Fi', async () => {
    const server = await rawServer(({ socket }) => socket.destroy());
    servers.push(server);
    const target = mac({ port: server.port, hosts: [LOOPBACK] });
    assert.deepEqual(await wordsFor(target), {
      kind: 'unreachable',
      title: 'The connection to Studio Mac broke off.',
      detail: 'Try again. If it keeps happening, quit AuthDeck Agent on the computer and open it again.',
    });
  });

  it('an address AuthDeck is not trying says so', () => {
    const held = RequestError.unreached('held', 'AuthDeck closed while connecting to 192.168.1.5.', 'Choose Connect on the notice.');
    assert.deepEqual(describePairError(held, mac()), { kind: 'unreachable', title: held.message, detail: held.hint });
  });
});

describe('a typed address', () => {
  const at = '192.168.1.5:47474';

  it('tells a closed program, one that hangs, another program and silence apart, on real sockets', async () => {
    assert.equal(await askHello(LOOPBACK, await closedPort(), 4000), 'refused');
    const web = await rawServer(({ socket }) => socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'));
    const mute = await rawServer(() => undefined);
    servers.push(web, mute);
    assert.equal(await askHello(LOOPBACK, web.port, 1400), 'other');
    assert.equal(await askHello(LOOPBACK, mute.port, 200), 'mute', 'it sent nothing, so nothing answered');
    setTcpTransport({ connect: () => new Promise(() => undefined) });
    assert.equal(await askHello('192.168.1.5', 47474, 50), 'silent');
  });

  it('has words for each', () => {
    assert.deepEqual(noAgentWords('refused', at), {
      title: `AuthDeck Agent doesn't seem to be open at ${at}.`,
      detail: 'A computer seems to be on there. Open AuthDeck Agent on it, or check the address.',
    });
    assert.deepEqual(noAgentWords('mute', at), {
      title: `AuthDeck Agent didn't answer at ${at}.`,
      detail: 'Try again. If it keeps happening, check the address, or quit AuthDeck Agent on the computer and open it again.',
    });
    assert.deepEqual(noAgentWords('other', at), {
      title: `AuthDeck Agent wasn't found at ${at}.`,
      detail: 'Something else answered there. Check the address.',
    });
    assert.deepEqual(noAgentWords('silent', at), {
      title: `Nothing answered at ${at}.`,
      detail:
        'Check the address, that AuthDeck Agent is open there and that both devices are on the same Wi-Fi.' +
        ` On a Windows computer, also allow AuthDeck Agent in the firewall.${PHONE_HOTSPOT}`,
    });
  });
});

describe('the list, the first step and forgetting a computer', () => {
  it('an empty list names the hotspot, any other the simple checks', () => {
    assert.equal(notListedWords(true), PHONE_HOTSPOT.trim());
    Platform.OS = 'ios';
    assert.equal(notListedWords(true), PHONE_HOTSPOT.trim().replace('Still nothing?', `Still nothing?${LOCAL_NETWORK}`));
    assert.equal(notListedWords(false), 'Not listed? Check that AuthDeck Agent is open on the computer and that both devices are on the same Wi-Fi, or enter its address.');
  });

  it('says where the program comes from, and names the button that unpairs', () => {
    assert.equal(GET_AGENT, 'Not installed yet? On the computer, go to authdeck.in/apps.');
    assert.equal(NO_CODE, 'No code or PIN there? Click “Pair another device”.');
    assert.ok(fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'src', 'renderer', 'renderer.ts'), 'utf8').includes("'Pair another device'"), 'the button has another name');
    assert.equal(stopTrustingWords('Studio Mac'), 'To stop Studio Mac trusting this device as well, open AuthDeck Agent on it and click Unpair beside this device.');
  });
});

// The words that stand in the screens themselves, read from the source: they need no case to show.
const SRC = path.join(__dirname, '..', 'src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

describe('words for people who installed the program from the website', () => {
  const SENTENCES: [file: string, sentence: string][] = [
    ['screens/pair/PairScreen.tsx', 'Open AuthDeck Agent on your computer.'],
    ['screens/pair/PairScreen.tsx', 'Scan the QR code it shows, or pick the computer and type its PIN.'],
    ['screens/pair/PairScreen.tsx', 'Type the address it shows, then its PIN.'],
    ['screens/pair/NetworkPanel.tsx', "Browsers can't search the network. Type the address AuthDeck Agent shows on your computer, below the PIN."],
    ['screens/pair/NetworkPanel.tsx', 'Looking for computers with AuthDeck Agent open. This takes a few seconds.'],
    ['screens/pair/NetworkPanel.tsx', 'No computers found yet. Open AuthDeck Agent on your computer, check that both devices are on the same Wi-Fi, then scan again.'],
    ['screens/pair/AddressSheet.tsx', 'AuthDeck Agent shows it on your computer, below the PIN.'],
    ['screens/pair/AddressSheet.tsx', 'or 192.168.1.24:47474 if AuthDeck Agent uses another port.'],
    ['screens/pair/AddressSheet.tsx', 'You can leave out :${defaultPort()} at the end.'],
    ['screens/pair/useNetworkScan.ts', "This device isn't on a Wi-Fi network. Join the same one as your computer, then scan again. If your computer uses this device's hotspot, scan its QR code instead."],
    ['screens/pair/PinStep.tsx', 'Copy it from the AuthDeck Agent window, or type it.'],
    ['screens/pair/ScanSheet.tsx', 'Point the camera at the code in the AuthDeck Agent window.'],
    ['screens/pair/ScanSheet.tsx', 'That QR code is from an older version of AuthDeck Agent. Update it on the computer, then scan its new code.'],
    ['screens/pair/ScanSheet.tsx', "That QR code isn't an AuthDeck pairing code. Scan the one AuthDeck Agent shows on your computer."],
    ['screens/pair/pairing.ts', 'Open pairing in AuthDeck Agent on ${name}. If it says pairing is paused, wait, then type the new PIN.'],
    ['screens/pair/pairing.ts', 'Type the 6-digit PIN shown in the AuthDeck Agent window on ${target.name}.'],
    ['net/client.ts', 'Open pairing in AuthDeck Agent. If it says pairing is paused, wait, then type the new PIN.'],
    ['net/client.ts', 'Update this app and AuthDeck Agent on the computer.'],
    ['net/client.ts', "'This computer runs an older version of AuthDeck Agent.', hint: 'Update AuthDeck Agent on the computer, then try again.'"],
    ['net/connection.ts', 'AuthDeck keeps trying to reconnect. Check that AuthDeck Agent is open on the computer.'],
    ['screens/deck/DeckScreen.tsx', 'Your starter pages are built from the apps on ${name}. Open AuthDeck Agent there.'],
    ['screens/edit/AppPicker.tsx', 'Check that AuthDeck Agent is open on the computer and that both devices are on the same Wi-Fi.'],
    ['screens/settings/SettingsSheet.tsx', '<ValueRow label="AuthDeck Agent"'],
  ];
  for (const [file, sentence] of SENTENCES) it(`${file}: ${sentence.slice(0, 60)}`, () => assert.ok(source(file).includes(sentence)));

  it('no screen names Node, the command-line agent or its file', () => {
    const files = fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    assert.ok(files.length > 100);
    for (const file of files) {
      const code = source(file).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /authdeck-agent\.cjs|authdeck-agent pair|Node\.js|--revoke-all/, file);
    }
  });
});
