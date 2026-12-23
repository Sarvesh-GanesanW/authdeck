/**
 * The real agent (startAgent) in a child process, for the reliability tests: they kill it with
 * SIGKILL to stand in for a crash. AUTHDECK_HOME must name a temp home whose agent.json sets
 * `receiveDir`; the ports come from FT_LINK_PORT and FT_TRANSFER_PORT, and test faults from
 * FT_FAULT_CORRUPT_CHUNK and FT_FAULT_DROP_CHUNK. Talks to the test over IPC:
 *   -> { type: 'ready', linkKey, pairSecret }      once listening, pairing open
 *   <- { type: 'offer', id, deviceId, path }       offerToDevice; answered { type: 'offered', id, offer } or { type: 'offered', id, error }
 *   <- { type: 'revoke', id, deviceId }            unpair; answered { type: 'revoked', id }
 */
import { startAgent } from '../../../src/agent';
import { authdeckHome, loadLinkKey } from '../../../src/config';
import type { TransferFaults } from '../../../src/transfer/routes';
import { toBase64Url } from '../../../src/vault/bytes';

const home = process.env.AUTHDECK_HOME;
if (!home || !process.send) throw new Error('Run with AUTHDECK_HOME set to a temp home, over IPC.');
const send = process.send.bind(process);

function faultsFromEnv(env: NodeJS.ProcessEnv): TransferFaults {
  const faults: TransferFaults = {};
  if (env.FT_FAULT_CORRUPT_CHUNK) faults.corruptChunk = Number(env.FT_FAULT_CORRUPT_CHUNK);
  if (env.FT_FAULT_DROP_CHUNK) faults.dropChunk = Number(env.FT_FAULT_DROP_CHUNK);
  return faults;
}

const agent = await startAgent(
  { port: Number(process.env.FT_LINK_PORT), transferPort: Number(process.env.FT_TRANSFER_PORT), dryRun: true, transferFaults: faultsFromEnv(process.env) },
  (line) => console.log(line),
);
const window = agent.openPairing();
send({ type: 'ready', linkKey: toBase64Url(loadLinkKey(authdeckHome()).public), pairSecret: window.pairSecret, transferPort: agent.transferPort });

process.on('message', (message: { type: string; id: number; deviceId: string; path?: string }) => {
  if (message.type === 'offer') {
    agent.offerToDevice(message.deviceId, message.path!).then(
      (offer) => send({ type: 'offered', id: message.id, offer }),
      (err: Error) => send({ type: 'offered', id: message.id, error: err.message }),
    );
  } else if (message.type === 'revoke') {
    agent.revokeDevice(message.deviceId);
    send({ type: 'revoked', id: message.id });
  }
});
process.on('disconnect', () => void agent.stop().finally(() => process.exit(0)));
