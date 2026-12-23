/**
 * A website's side of the link to AuthDeck Agent on the same computer, for a browser: finds the
 * agent, pairs by the PIN its window shows, and opens an encrypted session that may list and press
 * keys. The page must be on the agent's list of websites (docs/agent.md, "Websites").
 *
 * This browser's key stays in IndexedDB in a form no script can read (../src/link/browserKey.ts).
 * The computer's key is kept beside it, so another program on the port can't pass for the computer.
 */
import { BrowserKey, NoBrowserKey, makeBrowserKeyPair, type BrowserKeyPair, type SubtleX25519 } from '../src/link/browserKey';
import type { SecureChannel } from '../src/link/channel';
import { LinkRefusal } from '../src/link/errors';
import { PinPairingClient, SessionClient } from '../src/link/handshakes';
import { DEFAULT_PORT, HELLO_PATH, WS_PATH, type AgentInfo, type DeckEvents, type DeckMethods, type HelloResponse, type Methods, type ProtocolError, type WebsiteMethod } from '../src/protocol';

export { NoBrowserKey };

/** Never another computer: only this one can be the one a page is shown on. */
const HERE = '127.0.0.1';
const DATABASE = 'authdeck-link';
const STORE = 'computer';
const ONLY = 'this';
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const OPEN_TIMEOUT_MS = 8000;
/** A browser may ask its person first whether the page may speak with this computer. */
const FIRST_OPEN_TIMEOUT_MS = 60_000;
/** A program that takes the connection and then says nothing is not the agent. */
const SHAKE_TIMEOUT_MS = 20_000;
/** Longer than a key may run or the computer may ask. */
const REQUEST_TIMEOUT_MS = 15 * 60_000;

type Results = { [M in WebsiteMethod]: M extends keyof DeckMethods ? DeckMethods[M] : M extends keyof Methods ? Methods[M] : never };

/** What this browser remembers of the computer it is paired with. */
export interface PairedComputer {
  agentId: string;
  name: string;
  port: number;
  agentKey: Uint8Array;
  pair: BrowserKeyPair<CryptoKey>;
}

/** The computer said no; `error` is what a person should read. */
export class DeckRefused extends Error {
  constructor(readonly error: ProtocolError) {
    super(error.message);
    this.name = 'DeckRefused';
  }
}

/** Nothing answered: the agent isn't running, the page isn't on its list, or the browser doesn't allow it. */
export class DeckUnreachable extends Error {
  constructor() {
    super('AuthDeck Agent did not answer on this computer.');
    this.name = 'DeckUnreachable';
  }
}

const subtle = (): SubtleX25519<CryptoKey> => {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new NoBrowserKey();
  return crypto.subtle as unknown as SubtleX25519<CryptoKey>;
};
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

/** The agent on this computer, or null. It answers only a page on its list; a page that isn't is offered there. */
export async function findAgent(port = DEFAULT_PORT): Promise<HelloResponse | null> {
  try {
    const answer = await fetch(`http://${HERE}:${port}${HELLO_PATH}`, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    const hello = (await answer.json()) as HelloResponse;
    return hello.app === 'authdeck-agent' ? hello : null;
  } catch {
    return null;
  }
}

async function database<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('The browser did not open its storage.'));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = use(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('The browser did not keep the key.'));
    });
  } finally {
    db.close();
  }
}

export async function pairedComputer(): Promise<PairedComputer | null> {
  return ((await database('readonly', (store) => store.get(ONLY))) as PairedComputer | undefined) ?? null;
}

/** Forgets the computer and this browser's key. The agent's window still lists the browser until it is taken away there. */
export async function forgetComputer(): Promise<void> {
  await database('readwrite', (store) => store.delete(ONLY));
}

/** A socket whose messages are read one by one while the handshake runs. */
class Frames {
  private readonly queue: (Uint8Array | ProtocolError)[] = [];
  private wake: (() => void) | null = null;
  onFrame: ((frame: Uint8Array) => void) | null = null;
  onClose: (() => void) | null = null;
  private closed = false;

  private constructor(private readonly socket: WebSocket) {
    socket.binaryType = 'arraybuffer';
    socket.onmessage = ({ data }) => {
      if (this.onFrame) {
        if (data instanceof ArrayBuffer) this.onFrame(new Uint8Array(data));
        else this.close();
        return;
      }
      this.queue.push(data instanceof ArrayBuffer ? new Uint8Array(data) : refusalOf(String(data)));
      this.wake?.();
    };
    socket.onclose = () => {
      this.closed = true;
      this.wake?.();
      this.onClose?.();
    };
  }

  static open(port: number, timeoutMs: number): Promise<Frames> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://${HERE}:${port}${WS_PATH}`);
      const fail = () => {
        clearTimeout(timer);
        socket.close();
        reject(new DeckUnreachable());
      };
      const timer = setTimeout(fail, timeoutMs);
      const frames = new Frames(socket);
      socket.onopen = () => {
        clearTimeout(timer);
        socket.onerror = null;
        resolve(frames);
      };
      socket.onerror = fail;
    });
  }

  send(frame: Uint8Array): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(Uint8Array.from(frame));
  }

  close(): void {
    this.socket.close();
  }

  /** The next frame of the handshake; a refusal in plain text is thrown. */
  async next(): Promise<Uint8Array> {
    while (this.queue.length === 0) {
      if (this.closed) throw new DeckUnreachable();
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
    const message = this.queue.shift()!;
    if (message instanceof Uint8Array) return message;
    throw new DeckRefused(message);
  }
}

function refusalOf(text: string): ProtocolError {
  try {
    const { error } = JSON.parse(text) as { error?: ProtocolError };
    if (typeof error?.code === 'string' && typeof error.message === 'string') return { code: error.code, message: error.message, ...(typeof error.hint === 'string' ? { hint: error.hint } : {}) };
  } catch {
    // Not from an agent.
  }
  return { code: 'failed', message: 'The computer gave an answer this page does not understand.' };
}

/** Handshake errors in one shape: what the computer said is a DeckRefused. */
async function shaking<T>(frames: Frames, steps: () => Promise<T>): Promise<T> {
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    const silence = new Promise<never>((_, reject) => (late = setTimeout(() => reject(new DeckUnreachable()), SHAKE_TIMEOUT_MS)));
    return await Promise.race([steps(), silence]);
  } catch (err) {
    frames.close();
    throw err instanceof LinkRefusal ? new DeckRefused(err.error) : err;
  } finally {
    clearTimeout(late);
  }
}

/** Pairs this browser with the PIN shown in AuthDeck Agent under Websites, and remembers the computer. */
export async function pairWithPin(pin: string, port = DEFAULT_PORT): Promise<PairedComputer> {
  const pair = await makeBrowserKeyPair(subtle());
  const key = await BrowserKey.open(subtle(), pair);
  const frames = await Frames.open(port, FIRST_OPEN_TIMEOUT_MS);
  const computer = await shaking(frames, async () => {
    const client = new PinPairingClient(key, pin.replace(/\s/g, ''), { deviceId: 'website', deviceName: 'Browser', scope: 'press' }, random);
    frames.send(client.start());
    frames.send(client.hello(await frames.next()));
    const accept = await frames.next();
    await key.prepareFor(accept);
    frames.send(client.finish(accept, MAX_MESSAGE_BYTES));
    const { agent, agentKey } = client.confirm(await frames.next());
    return { agentId: agent.agentId, name: agent.name, port, agentKey, pair };
  });
  frames.close();
  await database('readwrite', (store) => store.put(computer, ONLY));
  return computer;
}

/** An open session with the agent on this computer. */
export class DeckLink {
  private nextId = 1;
  private readonly waiting = new Map<string, { resolve: (result: never) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  /** Called for deck.changed and deck.state. */
  onEvent: (<E extends keyof DeckEvents>(event: E, data: DeckEvents[E]) => void) | null = null;
  onClose: (() => void) | null = null;

  private constructor(
    private readonly frames: Frames,
    private readonly channel: SecureChannel,
    readonly agent: AgentInfo,
  ) {
    frames.onFrame = (frame) => this.receive(frame);
    frames.onClose = () => this.ended();
  }

  static async open(computer: PairedComputer): Promise<DeckLink> {
    const key = await BrowserKey.open(subtle(), computer.pair);
    await key.prepare(computer.agentKey);
    const frames = await Frames.open(computer.port, OPEN_TIMEOUT_MS);
    return shaking(frames, async () => {
      const client = new SessionClient(key, computer.agentKey, random);
      frames.send(client.hello());
      const accept = await frames.next();
      await key.prepareFor(accept);
      const { channel, agent } = client.accept(accept, MAX_MESSAGE_BYTES);
      const link = new DeckLink(frames, channel, agent);
      // The agent counts a session from its first encrypted request.
      await link.request('ping', {});
      return link;
    });
  }

  /** Rejects with DeckRefused when the computer says no, and DeckUnreachable when the link ends first. */
  request<M extends WebsiteMethod>(method: M, params: Results[M]['params']): Promise<Results[M]['result']> {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new DeckUnreachable());
      }, REQUEST_TIMEOUT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      for (const frame of this.channel.seal(JSON.stringify({ id, method, params }))) this.frames.send(frame);
    });
  }

  close(): void {
    this.frames.close();
  }

  private receive(frame: Uint8Array): void {
    let message: { id?: string; ok?: boolean; result?: unknown; error?: ProtocolError; event?: keyof DeckEvents; data?: unknown };
    try {
      const text = this.channel.open(frame);
      if (text === null) return;
      message = JSON.parse(text) as typeof message;
    } catch {
      this.close();
      return;
    }
    if (message.event !== undefined) {
      this.onEvent?.(message.event, message.data as never);
      return;
    }
    const waiting = this.waiting.get(message.id ?? '');
    if (!waiting) return;
    this.waiting.delete(message.id!);
    clearTimeout(waiting.timer);
    if (message.ok === true) waiting.resolve(message.result as never);
    else waiting.reject(new DeckRefused(message.error ?? { code: 'failed', message: 'This did not work on the computer.' }));
  }

  private ended(): void {
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(new DeckUnreachable());
    }
    this.waiting.clear();
    this.onClose?.();
  }
}
