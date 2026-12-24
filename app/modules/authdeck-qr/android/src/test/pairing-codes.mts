// Writes resources/pairing-codes.txt: the pairing code as AuthDeck Agent draws it, with made-up values.
//   cd agent && npx tsx ../app/modules/authdeck-qr/android/src/test/pairing-codes.mts
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { pairUrl, qrModules } from '../../../../../../agent/src/banner';

const made = (length: number, first: number) => Uint8Array.from({ length }, (_, i) => (first + i * 37) % 256);
const secret = Buffer.from(made(16, 91)).toString('base64url');
const codes = [
  { name: 'Workbench', port: 48123, hosts: ['192.168.1.20'] },
  { name: "Ada Lovelace's MacBook Pro", port: 48123, hosts: ['192.168.178.120', '10.0.40.12', '172.20.10.4'] },
  { name: 'Büro 工作 PC', port: 48123, hosts: ['192.168.0.2', '192.168.56.1'] },
];
const lines = codes.map(({ name, port, hosts }) => {
  const text = pairUrl({ name, port, hosts, linkKey: made(32, 5), pairSecret: secret });
  return [`Pairing ${name}`, text, qrModules(text).map((row) => row.map((dark) => (dark ? '#' : '.')).join('')).join('/')].join('\t');
});
writeFileSync(fileURLToPath(new URL('./resources/pairing-codes.txt', import.meta.url)), `${lines.join('\n')}\n`);
