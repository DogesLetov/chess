// WebRTC transport: a single data channel between two browsers, no server.
//
// Signalling is manual — each player pastes the other's code. A code is the
// full local SDP with every ICE candidate already gathered (so there is no
// trickle round trip), deflated and base64url-encoded. Host candidates alone
// are enough on one LAN; for players on different networks the public STUN
// servers in NET.iceServers add server-reflexive ones, and a symmetric NAT on
// either side still needs a TURN server (see the comment in config.js).

import { NET } from './config.js';

/** `cb1` + mode char + base64url payload. Mode: `z` deflated, `r` raw. */
const PREFIX = 'cb1';

const b64urlEncode = (bytes) => {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const b64urlDecode = (str) => {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

async function deflate(text) {
  if (typeof CompressionStream === 'undefined') return null;
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(new TextEncoder().encode(text));
  writer.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream недоступен');
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

/** Turns a signalling payload into a copy-pasteable code. */
export async function encodeSignal(payload) {
  const json = JSON.stringify(payload);
  const packed = await deflate(json);
  if (packed && packed.length < json.length) return `${PREFIX}z${b64urlEncode(packed)}`;
  return `${PREFIX}r${b64urlEncode(new TextEncoder().encode(json))}`;
}

/** Inverse of {@link encodeSignal}. Throws a human-readable error on junk. */
export async function decodeSignal(code) {
  const text = String(code ?? '').trim().replace(/\s+/g, '');
  const mode = text.slice(PREFIX.length, PREFIX.length + 1);
  if (!text.startsWith(PREFIX) || (mode !== 'z' && mode !== 'r')) {
    throw new Error('Это не код «Шахматного Чапаева» — скопируйте его целиком');
  }
  const bytes = b64urlDecode(text.slice(PREFIX.length + 1));
  const json = mode === 'z' ? new TextDecoder().decode(await inflate(bytes)) : new TextDecoder().decode(bytes);
  let payload;
  try {
    payload = JSON.parse(json);
  } catch {
    throw new Error('Код повреждён — не хватило символов при копировании?');
  }
  if (!payload || !payload.sdp || !payload.sdp.sdp) throw new Error('В коде нет описания соединения');
  if (payload.v !== NET.protocolVersion) {
    throw new Error(`Код от другой версии игры (v${payload.v}, нужна v${NET.protocolVersion})`);
  }
  return payload;
}

export class Peer {
  constructor({ onOpen, onMessage, onClose, iceServers = NET.iceServers } = {}) {
    this.onOpen = onOpen ?? (() => {});
    this.onMessage = onMessage ?? (() => {});
    this.onClose = onClose ?? (() => {});
    this.closed = false;
    this.open = false;
    this.channel = null;

    this.pc = new RTCPeerConnection({ iceServers });
    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      if (state === 'connected') this.open = this.channel?.readyState === 'open';
      else if (state === 'failed' || state === 'closed') this._fail(`соединение: ${state}`);
    };
  }

  /** Host side: open a data channel and produce the first code. */
  async createOffer() {
    this._wire(this.pc.createDataChannel(NET.channelLabel, { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await this._waitIce();
    return encodeSignal({ v: NET.protocolVersion, sdp: this._localSdp() });
  }

  /** Client side: consume the host's code and produce the reply code. */
  async acceptOffer(code) {
    const { sdp } = await decodeSignal(code);
    this.pc.ondatachannel = (ev) => this._wire(ev.channel);
    await this.pc.setRemoteDescription(sdp);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await this._waitIce();
    return encodeSignal({ v: NET.protocolVersion, sdp: this._localSdp() });
  }

  /** Host side, second step: consume the client's reply. */
  async acceptAnswer(code) {
    const { sdp } = await decodeSignal(code);
    if (sdp.type !== 'answer') throw new Error('Ожидался ответный код соперника, а это код комнаты');
    await this.pc.setRemoteDescription(sdp);
  }

  _localSdp() {
    const d = this.pc.localDescription;
    return d ? { type: d.type, sdp: d.sdp } : null;
  }

  _wire(channel) {
    this.channel = channel;
    channel.onopen = () => {
      this.open = true;
      this.onOpen();
    };
    channel.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this.onMessage(msg);
    };
    channel.onclose = () => this._fail('канал закрыт');
    channel.onerror = () => this._fail('ошибка канала');
  }

  /** False when the channel is not usable — the caller must not apply locally. */
  send(msg) {
    if (this.closed || this.channel?.readyState !== 'open') return false;
    this.channel.send(JSON.stringify(msg));
    return true;
  }

  /**
   * Non-trickle ICE: wait until every candidate is in the SDP so one code is
   * enough per direction. An unreachable STUN server must not hang the UI, so
   * the wait is bounded — host candidates gathered by then still work on LAN.
   */
  _waitIce(timeout = NET.iceTimeoutMs) {
    const pc = this.pc;
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      let timer = 0;
      const done = () => {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onChange);
        resolve();
      };
      const onChange = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      timer = setTimeout(done, timeout);
      pc.addEventListener('icegatheringstatechange', onChange);
    });
  }

  _fail(reason) {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.onClose(reason);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    try {
      this.channel?.close();
    } catch {
      /* already gone */
    }
    try {
      this.pc.close();
    } catch {
      /* already gone */
    }
  }
}
