import { createHash, randomBytes } from 'node:crypto';
import * as https from 'node:https';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const WS_OPCODE_CONTINUATION = 0x0;
export const WS_OPCODE_TEXT = 0x1;
export const WS_OPCODE_BINARY = 0x2;
export const WS_OPCODE_CLOSE = 0x8;
export const WS_OPCODE_PING = 0x9;
export const WS_OPCODE_PONG = 0xa;

export type DecodedWsFrame = {
  fin: boolean;
  opcode: number;
  payload: Buffer;
};

/**
 * Encodes a client-to-server RFC 6455 masked WebSocket frame.
 */
export function encodeClientFrame(
  opcode: number,
  payload: Buffer,
  maskKey: Buffer = randomBytes(4)
): Buffer {
  const len = payload.length;
  let headerLen = 2 + 4;
  if (len >= 126 && len <= 0xffff) {
    headerLen += 2;
  } else if (len > 0xffff) {
    headerLen += 8;
  }

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f); // FIN=1

  let offset = 2;
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  maskKey.copy(out, offset, 0, 4);
  offset += 4;

  for (let i = 0; i < len; i++) {
    out[offset + i] = payload[i]! ^ maskKey[i & 3]!;
  }
  return out;
}

/**
 * Streaming RFC 6455 frame decoder supporting fragmentation, 16/64-bit lengths, and control frames.
 */
export class WebSocketFrameDecoder {
  private buf: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private fragBytes = 0;
  private readonly maxMessageBytes: number;

  constructor(maxMessageBytes = 16 * 1024 * 1024) {
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Buffer): Array<{ opcode: number; payload: Buffer }> {
    if (chunk.length === 0) return [];
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const messages: Array<{ opcode: number; payload: Buffer }> = [];

    while (this.buf.length >= 2) {
      const b0 = this.buf[0]!;
      const b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buf.length < 4) break;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) break;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessageBytes)) {
          throw new Error(`ws_frame_too_large:${big.toString()}`);
        }
        payloadLen = Number(big);
        offset = 10;
      }

      if (payloadLen > this.maxMessageBytes) {
        throw new Error(`ws_frame_too_large:${payloadLen}`);
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this.buf.length < totalFrameLen) break;

      const payload = Buffer.from(
        this.buf.subarray(offset + maskLen, offset + maskLen + payloadLen)
      );
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i++) {
          payload[i] = payload[i]! ^ mask[i & 3]!;
        }
      }

      this.buf =
        this.buf.length === totalFrameLen
          ? Buffer.alloc(0)
          : Buffer.from(this.buf.subarray(totalFrameLen));

      // Control frames (Close/Ping/Pong) are never fragmented and may arrive mid-fragment
      if (opcode >= 0x8) {
        messages.push({ opcode, payload });
        continue;
      }

      if (opcode === WS_OPCODE_CONTINUATION) {
        if (this.fragOpcode === null) {
          throw new Error('ws_unexpected_continuation');
        }
        this.fragBytes += payload.length;
        if (this.fragBytes > this.maxMessageBytes) {
          throw new Error(`ws_message_too_large:${this.fragBytes}`);
        }
        this.fragChunks.push(payload);
        if (fin) {
          messages.push({
            opcode: this.fragOpcode,
            payload: Buffer.concat(this.fragChunks),
          });
          this.fragOpcode = null;
          this.fragChunks = [];
          this.fragBytes = 0;
        }
      } else if (!fin) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
        this.fragBytes = payload.length;
      } else {
        messages.push({ opcode, payload });
      }
    }

    return messages;
  }
}

export type TlsWebSocketHandle = {
  sendJson: (value: unknown) => void;
  sendText: (text: string) => void;
  ping: () => void;
  close: (code?: number, reason?: string) => void;
  readonly isClosed: boolean;
};

export type ConnectTlsWebSocketOptions = {
  url: string;
  headers?: Record<string, string>;
  handshakeTimeoutMs?: number;
  signal?: AbortSignal;
  onMessage: (text: string) => void;
  onClose?: (code: number, reason: string) => void;
  onError?: (err: Error) => void;
};

/**
 * Connects an outbound TLS WebSocket (wss://) using Node's built-in `node:https`,
 * supporting custom Bearer Authorization and Google Cloud headers with zero npm dependencies.
 */
export function connectTlsWebSocket(
  options: ConnectTlsWebSocketOptions
): Promise<TlsWebSocketHandle> {
  const parsed = new URL(options.url);
  if (parsed.protocol !== 'wss:') {
    return Promise.reject(new Error(`Only wss:// URLs are supported (got ${parsed.protocol})`));
  }

  const secKey = randomBytes(16).toString('base64');
  const expectedAccept = createHash('sha1')
    .update(`${secKey}${WS_GUID}`)
    .digest('base64');

  return new Promise<TlsWebSocketHandle>((resolve, reject) => {
    let settled = false;
    let closed = false;
    let socketRef: Duplex | null = null;
    const decoder = new WebSocketFrameDecoder();

    const failHandshake = (err: Error) => {
      if (settled) return;
      settled = true;
      closed = true;
      reject(err);
    };

    const req = https.request({
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Host: parsed.host,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': secKey,
        'Sec-WebSocket-Version': '13',
        ...(options.headers ?? {}),
      },
    });

    const timeoutMs = options.handshakeTimeoutMs ?? 12_000;
    const handshakeTimer = setTimeout(() => {
      req.destroy(new Error('ws_handshake_timeout'));
      failHandshake(new Error('ws_handshake_timeout'));
    }, timeoutMs);

    const onAbort = () => {
      clearTimeout(handshakeTimer);
      if (socketRef && !closed) {
        closed = true;
        try {
          socketRef.destroy();
        } catch {
          /* ignore */
        }
      } else {
        req.destroy();
      }
      failHandshake(new Error('ws_aborted'));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(handshakeTimer);
        req.destroy();
        failHandshake(new Error('ws_aborted'));
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('response', (res) => {
      clearTimeout(handshakeTimer);
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => {
        if (chunks.reduce((acc, b) => acc + b.length, 0) < 4096) chunks.push(c);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8').slice(0, 400);
        failHandshake(new Error(`ws_http_${res.statusCode ?? 0}:${body}`));
      });
    });

    req.on('error', (err) => {
      clearTimeout(handshakeTimer);
      if (!settled) {
        failHandshake(err);
      } else {
        options.onError?.(err);
      }
    });

    req.on('upgrade', (res, socket, head) => {
      clearTimeout(handshakeTimer);
      const acceptHeader = String(res.headers['sec-websocket-accept'] ?? '').trim();
      if (acceptHeader !== expectedAccept) {
        socket.destroy();
        failHandshake(new Error('ws_invalid_accept_header'));
        return;
      }

      socketRef = socket;
      settled = true;
      const tcpSock = socket as Duplex & {
        setNoDelay?: (noDelay?: boolean) => void;
        setKeepAlive?: (enable?: boolean, initialDelay?: number) => void;
      };
      tcpSock.setNoDelay?.(true);
      tcpSock.setKeepAlive?.(true, 15_000);

      const writeRawFrame = (opcode: number, payload: Buffer) => {
        if (closed || socket.destroyed) return;
        try {
          socket.write(encodeClientFrame(opcode, payload));
        } catch (err) {
          options.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      };

      const closeHandle = (code = 1000, reason = '') => {
        if (closed) return;
        closed = true;
        options.signal?.removeEventListener('abort', onAbort);
        try {
          const reasonBuf = Buffer.from(reason.slice(0, 120), 'utf8');
          const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
          payload.writeUInt16BE(code, 0);
          reasonBuf.copy(payload, 2);
          socket.write(encodeClientFrame(WS_OPCODE_CLOSE, payload));
          socket.end();
        } catch {
          socket.destroy();
        }
      };

      const handleDecodedFrames = (chunk: Buffer) => {
        try {
          const frames = decoder.push(chunk);
          for (const frame of frames) {
            if (frame.opcode === WS_OPCODE_TEXT || frame.opcode === WS_OPCODE_BINARY) {
              // Vertex BidiGenerateContent may send JSON over either text (0x1) or binary (0x2) frames!
              options.onMessage(frame.payload.toString('utf8'));
            } else if (frame.opcode === WS_OPCODE_PING) {
              writeRawFrame(WS_OPCODE_PONG, frame.payload);
            } else if (frame.opcode === WS_OPCODE_CLOSE) {
              let closeCode = 1000;
              let closeReason = '';
              if (frame.payload.length >= 2) {
                closeCode = frame.payload.readUInt16BE(0);
                closeReason = frame.payload.subarray(2).toString('utf8');
              }
              if (!closed) {
                closed = true;
                options.signal?.removeEventListener('abort', onAbort);
                try {
                  socket.end();
                } catch {
                  socket.destroy();
                }
              }
              options.onClose?.(closeCode, closeReason);
            }
          }
        } catch (err) {
          const e = err instanceof Error ? err : new Error(String(err));
          options.onError?.(e);
          closeHandle(1002, 'protocol_error');
        }
      };

      socket.on('data', handleDecodedFrames);
      socket.on('error', (err) => {
        options.onError?.(err);
      });
      socket.on('close', () => {
        options.signal?.removeEventListener('abort', onAbort);
        if (!closed) {
          closed = true;
          options.onClose?.(1006, 'socket_closed');
        }
      });

      const handle: TlsWebSocketHandle = {
        sendText(text: string) {
          writeRawFrame(WS_OPCODE_TEXT, Buffer.from(text, 'utf8'));
        },
        sendJson(value: unknown) {
          writeRawFrame(WS_OPCODE_TEXT, Buffer.from(JSON.stringify(value), 'utf8'));
        },
        ping() {
          writeRawFrame(WS_OPCODE_PING, Buffer.from('ka', 'utf8'));
        },
        close(code = 1000, reason = '') {
          closeHandle(code, reason);
        },
        get isClosed() {
          return closed;
        },
      };

      if (head && head.length > 0) {
        queueMicrotask(() => handleDecodedFrames(head));
      }

      resolve(handle);
    });

    req.end();
  });
}
