// DMX-udgange. Hver driver har: open(), send(Buffer 512), close(), og .status/.error
const dgram = require('dgram');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

let SerialPort = null;
try { ({ SerialPort } = require('serialport')); } catch { /* serialport ikke installeret */ }

class BaseOutput {
  constructor(cfg) { this.cfg = cfg; this.status = 'lukket'; this.error = null; }
  setError(err) { this.status = 'fejl'; this.error = String(err?.message || err); }
  async open() {}
  send() {}
  async close() {}
}

// ---------- ENTTEC DMX USB Pro (og kompatible: DMXking ultraDMX, m.fl.) ----------
// Spørg donglen, om den er en ENTTEC Pro (label 3 = parametre, label 10 = serienummer).
// Uden svar er det en forkert port (fx Bluetooth), og så meldes den ikke som aktiv.
const PROBE_MS = 1500;
function probeEnttec(port) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const done = (ok) => { clearTimeout(t); port.off('data', onData); resolve(ok); };
    const onData = (d) => {
      buf = Buffer.concat([buf, d]).slice(-600);
      for (let i = 0; i + 4 < buf.length; i++) {
        if (buf[i] !== 0x7e || (buf[i + 1] !== 3 && buf[i + 1] !== 10)) continue;
        const end = i + 4 + (buf[i + 2] | (buf[i + 3] << 8));
        if (end < buf.length && buf[end] === 0xe7) return done(true);
      }
    };
    const t = setTimeout(() => done(false), PROBE_MS);
    port.on('data', onData);
    port.write(Buffer.from([0x7e, 3, 2, 0, 0, 0, 0xe7, 0x7e, 10, 0, 0, 0xe7]), () => {});
  });
}
function closeQuietly(port) {
  return new Promise((r) => { const t = setTimeout(r, 1000); try { port.close(() => { clearTimeout(t); r(); }); } catch { clearTimeout(t); r(); } });
}

class EnttecPro extends BaseOutput {
  async open() {
    if (!SerialPort) throw new Error('serialport-modulet mangler');
    this.port = new SerialPort({ path: this.cfg.port, baudRate: 57600, autoOpen: false });
    await new Promise((res, rej) => this.port.open((e) => (e ? rej(e) : res())));
    this.port.on('error', (e) => this.setError(e));
    this.status = 'starter';
    if (!(await probeEnttec(this.port))) {
      await closeQuietly(this.port);
      this.port = null;
      this.status = 'lukket';
      throw new Error(`Ingen ENTTEC-dongle svarer på ${this.cfg.port}`);
    }
    this.port.on('close', () => { if (this.status !== 'fejl') this.status = 'lukket'; });
    this.status = 'aktiv';
  }
  send(data) {
    if (this.status !== 'aktiv' || !this.port?.isOpen || this.busy) return;
    const len = data.length + 1;
    const pkt = Buffer.alloc(len + 5);
    pkt[0] = 0x7e; pkt[1] = 6; pkt[2] = len & 0xff; pkt[3] = len >> 8; pkt[4] = 0;
    data.copy(pkt, 5);
    pkt[pkt.length - 1] = 0xe7;
    this.busy = true;
    this.port.write(pkt, () => { this.busy = false; });
  }
  async close() { if (this.port?.isOpen) await new Promise((r) => this.port.close(() => r())); this.status = 'lukket'; }
}

// ---------- ENTTEC Open DMX / billige FTDI-dongles ----------
class OpenDmx extends BaseOutput {
  async open() {
    if (!SerialPort) throw new Error('serialport-modulet mangler');
    this.port = new SerialPort({ path: this.cfg.port, baudRate: 250000, dataBits: 8, stopBits: 2, parity: 'none', autoOpen: false });
    await new Promise((res, rej) => this.port.open((e) => (e ? rej(e) : res())));
    this.port.on('error', (e) => this.setError(e));
    this.port.on('close', () => { if (this.status !== 'fejl') this.status = 'lukket'; });
    this.status = 'aktiv';
  }
  send(data) {
    if (!this.port?.isOpen || this.busy) return;
    this.busy = true;
    const frame = Buffer.concat([Buffer.from([0]), data]);
    this.port.set({ brk: true }, () => {
      setTimeout(() => {
        this.port.set({ brk: false }, () => {
          this.port.write(frame, () => this.port.drain(() => { this.busy = false; }));
        });
      }, 1);
    });
  }
  async close() { if (this.port?.isOpen) await new Promise((r) => this.port.close(() => r())); this.status = 'lukket'; }
}

// ---------- Art-Net ----------
class ArtNet extends BaseOutput {
  async open() {
    this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock.on('error', (e) => this.setError(e));
    await new Promise((r) => this.sock.bind(() => { this.sock.setBroadcast(true); r(); }));
    this.seq = 0;
    this.status = 'aktiv';
  }
  send(data) {
    if (!this.sock) return;
    const uni = Number(this.cfg.artnetUniverse ?? 0);
    const pkt = Buffer.alloc(18 + 512);
    pkt.write('Art-Net\0', 0, 'ascii');
    pkt.writeUInt16LE(0x5000, 8);
    pkt.writeUInt16BE(14, 10);
    this.seq = (this.seq % 255) + 1;
    pkt[12] = this.seq; pkt[13] = 0;
    pkt.writeUInt16LE(uni & 0x7fff, 14);
    pkt.writeUInt16BE(512, 16);
    data.copy(pkt, 18);
    this.sock.send(pkt, 6454, this.cfg.host || '255.255.255.255');
  }
  async close() { this.sock?.close(); this.sock = null; this.status = 'lukket'; }
}

// ---------- sACN (E1.31) ----------
const CID = crypto.randomBytes(16);
class Sacn extends BaseOutput {
  async open() {
    this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock.on('error', (e) => this.setError(e));
    await new Promise((r) => this.sock.bind(() => r()));
    this.seq = 0;
    this.status = 'aktiv';
  }
  send(data) {
    if (!this.sock) return;
    const uni = Math.max(1, Number(this.cfg.sacnUniverse ?? 1));
    const p = Buffer.alloc(638);
    p.writeUInt16BE(0x0010, 0); p.writeUInt16BE(0, 2);
    p.write('ASC-E1.17\0\0\0', 4, 'ascii');
    p.writeUInt16BE(0x7000 | (638 - 16), 16);
    p.writeUInt32BE(4, 18);
    CID.copy(p, 22);
    p.writeUInt16BE(0x7000 | (638 - 38), 38);
    p.writeUInt32BE(2, 40);
    p.write('DMX-styring', 44, 'utf8');
    p[108] = Number(this.cfg.priority ?? 100);
    p.writeUInt16BE(0, 109);
    this.seq = (this.seq + 1) % 256;
    p[111] = this.seq; p[112] = 0;
    p.writeUInt16BE(uni, 113);
    p.writeUInt16BE(0x7000 | (638 - 115), 115);
    p[117] = 0x02; p[118] = 0xa1;
    p.writeUInt16BE(0, 119); p.writeUInt16BE(1, 121); p.writeUInt16BE(513, 123);
    p[125] = 0;
    data.copy(p, 126);
    const host = this.cfg.host || `239.255.${(uni >> 8) & 0xff}.${uni & 0xff}`;
    this.sock.send(p, 5568, host);
  }
  async close() { this.sock?.close(); this.sock = null; this.status = 'lukket'; }
}

// ---------- ADJ MyDMX 2.0 / Nicolaudie (EKSPERIMENTEL) ----------
// Bruger producentens DasHard2006.dll via en lille PowerShell-bro, så både 32- og 64-bit DLL kan bruges.
const DLL_CANDIDATES = [
  'C:\\Windows\\SysWOW64\\DasHard2006.dll',
  'C:\\Windows\\System32\\DasHard2006.dll',
  'C:\\Program Files (x86)\\MyDMX 2.0\\DasHard2006.dll',
  'C:\\Program Files (x86)\\ADJ\\MyDMX 2.0\\DasHard2006.dll',
  'C:\\Program Files\\MyDMX 2.0\\DasHard2006.dll',
];

function findDll() {
  for (const p of DLL_CANDIDATES) if (fs.existsSync(p)) return p;
  for (const base of ['C:\\Program Files (x86)', 'C:\\Program Files']) {
    try {
      for (const dir of fs.readdirSync(base)) {
        const sub = path.join(base, dir);
        const direct = path.join(sub, 'DasHard2006.dll');
        if (fs.existsSync(direct)) return direct;
        try {
          for (const d2 of fs.readdirSync(sub)) {
            const p = path.join(sub, d2, 'DasHard2006.dll');
            if (fs.existsSync(p)) return p;
          }
        } catch { /* ignorer */ }
      }
    } catch { /* ignorer */ }
  }
  return null;
}

class MyDmx extends BaseOutput {
  async open() {
    let dll = (this.cfg.dllPath || '').trim().replace(/^"(.*)"$/, '$1') || findDll();
    // Er der kun angivet en mappe, så led efter DLL'en i den
    if (dll && fs.existsSync(dll) && fs.statSync(dll).isDirectory()) dll = path.join(dll, 'DasHard2006.dll');
    if (!dll || !fs.existsSync(dll)) throw new Error(`DasHard2006.dll ikke fundet${dll ? ` (${dll})` : ''}. Angiv den fulde sti til DLL-filen.`);
    const bits = this.cfg.dllBits === '64' ? 'System32' : 'SysWOW64';
    const ps = `C:\\Windows\\${bits}\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const script = path.join(__dirname, 'dashard-bridge.ps1').replace('app.asar', 'app.asar.unpacked');
    this.proc = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-DllPath', dll], { windowsHide: true });
    this.proc.on('exit', (code) => { if (this.status === 'aktiv') this.setError(`MyDMX-broen stoppede (kode ${code}). ${this.lastMsg || ''}`); });
    this.proc.stderr.on('data', (d) => { this.lastMsg = String(d).trim(); });
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('MyDMX-broen svarede ikke')), 15000);
      let buf = '';
      this.proc.stdout.on('data', (d) => {
        buf += d;
        const lines = buf.split(/\r?\n/); buf = lines.pop();
        for (const line of lines) {
          this.lastMsg = line;
          if (line.startsWith('OK')) { clearTimeout(t); res(); }
          if (line.startsWith('ERR')) { clearTimeout(t); rej(new Error(line.slice(4))); }
        }
      });
    });
    this.status = 'aktiv';
    this.info = this.lastMsg;
  }
  send(data) {
    if (!this.proc || this.proc.exitCode !== null) return;
    this.proc.stdin.write('F ' + data.toString('base64') + '\n');
  }
  async close() {
    this.status = 'lukket';
    const p = this.proc;
    if (p && p.exitCode === null) { try { p.stdin.write('Q\n'); } catch { /* lukket */ } setTimeout(() => { if (p.exitCode === null) p.kill(); }, 1000); }
    this.proc = null;
  }
}

const DRIVERS = {
  none: { name: 'Ingen (kun simulering)', cls: BaseOutput },
  enttecpro: { name: 'ENTTEC DMX USB Pro (og kompatible)', cls: EnttecPro, needsPort: true },
  opendmx: { name: 'ENTTEC Open DMX / FTDI-dongle', cls: OpenDmx, needsPort: true },
  artnet: { name: 'Art-Net (netværk)', cls: ArtNet },
  sacn: { name: 'sACN / E1.31 (netværk)', cls: Sacn },
  mydmx: { name: 'ADJ MyDMX 2.0 (eksperimentel)', cls: MyDmx },
};

async function listPorts() {
  if (!SerialPort) return [];
  // Bluetooth-porte er aldrig en DMX-dongle, så de vises ikke
  const ports = (await SerialPort.list()).filter((p) => !isBluetooth(p));
  return ports.map((p) => ({ path: p.path, label: `${p.path} – ${p.manufacturer || p.friendlyName || 'ukendt'}${p.serialNumber ? ' (' + p.serialNumber + ')' : ''}` }));
}

// Find donglens COM-port. Den gemte port bruges, hvis det stadig er samme USB-enhed.
// Ellers findes donglen på sit USB-id, så den virker i enhver USB-port.
const isBluetooth = (p) => /^BTHENUM/i.test(p.pnpId || '') || /bluetooth/i.test(p.friendlyName || '');
const usbId = (p) => (p.vendorId ? { vendorId: p.vendorId.toLowerCase(), productId: (p.productId || '').toLowerCase(), serialNumber: p.serialNumber || null } : null);
const sameDevice = (p, u) => !!(u && p.vendorId && p.vendorId.toLowerCase() === u.vendorId && (p.productId || '').toLowerCase() === u.productId);
async function resolvePort(cfg) {
  if (!SerialPort) throw new Error('serialport-modulet mangler');
  const ports = (await SerialPort.list()).filter((p) => !isBluetooth(p));
  const u = cfg.usb;
  const saved = ports.find((p) => p.path === cfg.port);
  if (saved && (!u || sameDevice(saved, u))) return { path: saved.path, usb: usbId(saved) || u || null };
  if (u) {
    const cand = ports.filter((p) => sameDevice(p, u));
    const hit = (u.serialNumber && cand.find((p) => p.serialNumber === u.serialNumber)) || (cand.length === 1 ? cand[0] : null);
    if (hit) return { path: hit.path, usb: usbId(hit) };
  }
  return null;
}

// Led efter en ENTTEC-dongle på alle USB-porte (bruges, når den gemte port ikke er en dongle)
async function findEnttecPort(exclude = []) {
  if (!SerialPort) return null;
  const ports = (await SerialPort.list()).filter((p) => !isBluetooth(p) && p.vendorId && !exclude.includes(p.path));
  for (const p of ports) {
    const port = new SerialPort({ path: p.path, baudRate: 57600, autoOpen: false });
    try {
      await new Promise((res, rej) => port.open((e) => (e ? rej(e) : res())));
      port.on('error', () => {});
      const ok = await probeEnttec(port);
      await closeQuietly(port);
      if (ok) return { path: p.path, usb: usbId(p) };
    } catch { /* optaget eller kan ikke åbnes */ }
  }
  return null;
}

function createOutput(cfg) {
  const d = DRIVERS[cfg.driver] || DRIVERS.none;
  return new d.cls(cfg);
}

module.exports = { DRIVERS, createOutput, listPorts, findDll, resolvePort, findEnttecPort };
