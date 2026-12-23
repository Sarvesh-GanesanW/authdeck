/**
 * The transfer port: HTTPS, TLS 1.3 only, with the pinned self-signed identity, the socket limits
 * of connections.ts, and short deadlines for peers that connect and say nothing.
 */
import type http from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { ConnectionLimits, connectionKey } from './connections';
import type { TlsIdentity } from './cert';

/** The TLS handshake must finish within this. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
/** Request headers must arrive within this; bodies have no overall deadline (a chunk on slow Wi-Fi takes a while). */
const HEADERS_TIMEOUT_MS = 5000;
/** A connection that moves no bytes for this long is closed. */
const IDLE_TIMEOUT_MS = 60_000;
const KEEP_ALIVE_TIMEOUT_MS = 5000;
const CONNECTIONS_CHECK_MS = 1000;

export class TransferPortInUseError extends Error {
  constructor(readonly port: number) {
    super(`Port ${port} is already in use, so file transfer is off. Another AuthDeck agent may be running; stop it, or set "transferPort" in agent.json.`);
    this.name = 'TransferPortInUseError';
  }
}

export class TransferHttpsServer {
  private readonly server: https.Server;
  readonly limits: ConnectionLimits;

  constructor(identity: TlsIdentity, handler: http.RequestListener, now: () => number = Date.now) {
    this.limits = new ConnectionLimits(now);
    this.server = https.createServer(
      {
        key: identity.keyPem,
        cert: identity.certPem,
        minVersion: 'TLSv1.3',
        maxVersion: 'TLSv1.3',
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        headersTimeout: HEADERS_TIMEOUT_MS,
        requestTimeout: 0,
        keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
        connectionsCheckingInterval: CONNECTIONS_CHECK_MS,
      },
      handler,
    );
    this.server.setTimeout(IDLE_TIMEOUT_MS, (socket) => socket.destroy());
    // The raw TCP socket, before TLS: counted from its first byte.
    this.server.on('connection', (socket: Socket) => {
      socket.on('error', () => socket.destroy());
      // Early-reset sockets arrive without peer endpoints and would all collide on "?|0".
      if (socket.destroyed || !socket.remoteAddress || !socket.remotePort) {
        socket.destroy();
        return;
      }
      const key = connectionKey(socket.remoteAddress, socket.remotePort);
      const close = () => socket.destroy();
      if (!this.limits.admit(key, socket.remoteAddress, close)) {
        socket.destroy();
        return;
      }
      socket.once('close', () => this.limits.release(key, close));
      if (socket.destroyed) this.limits.release(key, close);
    });
    this.server.on('tlsClientError', (_err, socket) => socket.destroy());
    this.server.on('clientError', (_err, socket) => socket.destroy());
  }

  /** Resolves with the bound port. */
  listen(port: number, host = '0.0.0.0'): Promise<number> {
    return new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => reject(err.code === 'EADDRINUSE' ? new TransferPortInUseError(port) : err);
      this.server.once('error', onError);
      this.server.listen(port, host, () => {
        this.server.off('error', onError);
        this.server.on('error', () => {});
        resolve((this.server.address() as AddressInfo).port);
      });
    });
  }

  close(): Promise<void> {
    this.limits.closeAll();
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
