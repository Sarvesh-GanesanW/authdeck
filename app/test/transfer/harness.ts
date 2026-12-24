/** A TransferController over the fake native module, a scripted link and in-memory saved state. */
import { afterEach } from 'node:test';

import type { FileMethod, FileMethods } from '../../src/protocol';
import { type ChosenComputer, EMPTY_SAVED, type FileLink, type SavedTransfers, type TransferComputer, TransferController, type TransferNotice } from '../../src/transfer/controller';
import type { SavedWaiting } from '../../src/transfer/waiting';
import { FakeTransferModule } from './fakeNative';

export const MAC: TransferComputer = { agentId: 'agent-mac', name: 'MacBook', host: '192.168.1.20' };
export const PIN = 'ab'.repeat(32);
export const id = (n: number): string => n.toString(16).padStart(32, '0');
export const token = (n: number): string => `ft1_${String(n).padStart(43, 'x')}`;

/** Files that wait are asked about again by timers, which would keep the test process alive: every controller stops with its test. */
const controllers: TransferController[] = [];
afterEach(() => controllers.splice(0).forEach((controller) => controller.stop()));

type Handler<M extends FileMethod> = (params: FileMethods[M]['params']) => Promise<FileMethods[M]['result']> | FileMethods[M]['result'];

/** A link error as the session raises one: a code and the computer's words. */
export class LinkError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class ScriptedLink implements FileLink {
  readonly sent: { method: FileMethod; params: unknown }[] = [];
  private readonly handlers = new Map<FileMethod, Handler<FileMethod>>();

  on<M extends FileMethod>(method: M, handler: Handler<M>): this {
    this.handlers.set(method, handler as unknown as Handler<FileMethod>);
    return this;
  }

  async request<M extends FileMethod>(method: M, params: FileMethods[M]['params']): Promise<FileMethods[M]['result']> {
    this.sent.push({ method, params });
    const handler = this.handlers.get(method);
    if (!handler) throw new LinkError('offline', 'MacBook is offline.');
    return (await handler(params)) as FileMethods[M]['result'];
  }

  sentOf(method: FileMethod): unknown[] {
    return this.sent.filter((s) => s.method === method).map((s) => s.params);
  }

  /** The files offered to the computer; what each request is called is left out. */
  offered(): { name: string; size: number }[] {
    return (this.sentOf('file.offer') as FileMethods['file.offer']['params'][]).map(({ name, size }) => ({ name, size }));
  }
}

export interface Harness {
  controller: TransferController;
  native: FakeTransferModule;
  link: ScriptedLink;
  notices: TransferNotice[];
  saved: () => SavedTransfers;
  /** What waits or could not be moved, as last written; null before the first write. */
  waiting: () => SavedWaiting | null;
  setComputer: (computer: TransferComputer | null) => void;
  /** The computer files queue for while offline; follows the connected one unless set. */
  setChosen: (computer: ChosenComputer | null) => void;
  beforeTransferCalls: () => number;
}

export function harness(
  options: {
    saved?: Partial<SavedTransfers>;
    waiting?: SavedWaiting | null;
    computer?: TransferComputer | null;
    native?: FakeTransferModule;
    link?: ScriptedLink;
    now?: () => number;
    /** Bytes downloads may still take on this phone; unknown unless given. */
    roomHere?: () => number;
    sizeOf?: (uri: string, isWrong: boolean) => number | null;
    onScreen?: () => boolean;
    letGo?: (files: readonly { uri: string }[]) => void;
    beforeTransfer?: () => Promise<void>;
  } = {},
): Harness {
  const native = options.native ?? new FakeTransferModule();
  const link = options.link ?? new ScriptedLink();
  const notices: TransferNotice[] = [];
  let saved: SavedTransfers = { ...EMPTY_SAVED, ...options.saved };
  let waiting: SavedWaiting | null = options.waiting ?? null;
  let computer = options.computer === undefined ? MAC : options.computer;
  let chosen: ChosenComputer | null | undefined;
  let asked = 0;
  const controller = new TransferController({
    native,
    link,
    computer: () => computer,
    chosenComputer: () => (chosen === undefined ? computer : chosen),
    computerName: (agentId) => (agentId === MAC.agentId ? MAC.name : 'Desktop'),
    storage: {
      load: async () => saved,
      save: async (next) => {
        saved = next;
      },
    },
    waiting: {
      load: async () => waiting,
      save: async (next) => {
        waiting = structuredClone(next);
      },
    },
    roomHere: options.roomHere,
    sizeOf: options.sizeOf,
    onScreen: options.onScreen,
    letGo: options.letGo,
    beforeTransfer: async () => {
      asked++;
      await options.beforeTransfer?.();
    },
    say: (notice) => notices.push(notice),
    now: options.now,
  });
  controllers.push(controller);
  return {
    controller,
    native,
    link,
    notices,
    saved: () => saved,
    waiting: () => waiting,
    setComputer: (next) => {
      computer = next;
    },
    setChosen: (next) => {
      chosen = next;
    },
    beforeTransferCalls: () => asked,
  };
}

/** Lets queued promise callbacks run. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
