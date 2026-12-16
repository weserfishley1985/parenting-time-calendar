'use strict';

const byId = id => document.getElementById(id);
const utf8 = new TextEncoder();
const urls = [];
let unlockedFiles = null;
let attempt = 0;

function localURL(blob) {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  return url;
}

function decodePDF(base64) {
  const raw = atob(base64);
  if (!raw.startsWith('%PDF-')) throw new Error('Invalid document');
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

async function decrypt(bytes, linkKey) {
  const header = bytes.subarray(0, 20);
  if (bytes.length < 36 || new TextDecoder().decode(header.subarray(0, 8)) !== 'PTCAL002') {
    throw new Error('Invalid encrypted file');
  }
  const raw = atob(linkKey.replace(/-/g, '+').replace(/_/g, '/') + '=');
  const keyBytes = Uint8Array.from(raw, character => character.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const compressed = await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv: header.subarray(8), additionalData: header, tagLength: 128},
    key, bytes.subarray(20)
  );
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

function showCalendar(payload) {
  const html = payload.calendarHtml;
  const meta = new DOMParser().parseFromString(html, 'text/html').getElementById('data');
  const sourceFile = JSON.parse(meta.textContent).planSource.file;
  if (!/^\.\.\/private\/[^/\\:]+\.pdf$/i.test(sourceFile)) throw new Error('Unexpected document filename');
  const sourceName = sourceFile.slice(3);
  const judgment = decodePDF(payload.judgmentPdf);
  const printable = decodePDF(payload.calendarPdf);
  const sourceURL = localURL(new Blob([judgment], {type: 'application/pdf'}));
  const calendarURL = localURL(new Blob([printable], {type: 'application/pdf'}));
  // The offline version keeps the original relative path. The online copy
  // uses an in-memory PDF URL; the calendar still computes each paragraph fragment.
  const sourceLine = "const sourcePDF = payload.planSource.file.split('/').map(encodeURIComponent).join('/');";
  if (html.split(sourceLine).length !== 2) throw new Error('Unsupported calendar');
  const onlineHTML = html.replace(sourceLine, 'const sourcePDF = ' + JSON.stringify(sourceURL) + ';');

  unlockedFiles = [
    ['dist/Interactive_Calendar.html', utf8.encode(html)],
    ['dist/Clickable_Calendar.pdf', printable],
    [sourceName, judgment],
  ];
  byId('printable').href = calendarURL;
  byId('calendar').src = localURL(new Blob([onlineHTML], {type: 'text/html;charset=utf-8'}));
  byId('status').textContent = '';
  byId('entrance').hidden = true;
  byId('viewer').hidden = false;
}

function clearCalendar() {
  attempt++;
  unlockedFiles = null;
  byId('viewer').hidden = true;
  byId('calendar').removeAttribute('src');
  byId('printable').removeAttribute('href');
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  byId('retry').hidden = true;
  byId('copy-status').textContent = '';
  byId('entrance').hidden = false;
}

async function openCalendar() {
  if (!location.hash) {
    location.replace('./personal.html');
    return;
  }
  clearCalendar();
  const current = attempt;
  const match = /^#k=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  if (!match) {
    byId('status').textContent = 'Open the complete link shared with you to view the calendar.';
    return;
  }
  if (!globalThis.crypto?.subtle || !globalThis.DecompressionStream) {
    byId('status').textContent = 'Open this link in an up-to-date browser to view the calendar.';
    return;
  }
  byId('status').textContent = 'Opening calendar…';
  let errorMessage = 'Could not load the calendar. Check your connection and try again.';
  try {
    const response = await fetch('./payload.bin?v=2', {cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer'});
    if (!response.ok) throw new Error('Unavailable');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (current !== attempt) return;
    errorMessage = 'This link could not open the calendar. Ask the sender for the current link.';
    const payload = await decrypt(bytes, match[1]);
    if (current !== attempt) return;
    errorMessage = 'The calendar file could not be opened. Ask for an updated release.';
    showCalendar(payload);
  } catch {
    if (current !== attempt) return;
    clearCalendar();
    byId('retry').hidden = false;
    byId('status').textContent = errorMessage;
  }
}

byId('retry').addEventListener('click', openCalendar);
byId('copy').addEventListener('click', async () => {
  const current = attempt;
  try {
    const link = new URL(location.href);
    link.search = '';
    await navigator.clipboard.writeText(link.href);
    if (current === attempt) byId('copy-status').textContent = 'Link copied.';
  } catch {
    if (current === attempt) byId('copy-status').textContent = 'Copy the full link from your address bar.';
  }
});
window.addEventListener('hashchange', openCalendar);
window.addEventListener('pagehide', clearCalendar);
window.addEventListener('pageshow', event => { if (event.persisted) openCalendar(); });
openCalendar();

// Standard, uncompressed ZIP. The three offline files retain their directory
// relationship so section links work after the recipient extracts the archive.
const crcTable = Uint32Array.from({length: 256}, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xEDB88320 : 0);
  return i >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const entries = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [path, bytes] of files) {
    const name = utf8.encode(path);
    const crc = crc32(bytes);
    const local = new Uint8Array(30);
    const head = new DataView(local.buffer);
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 0x800, true);
    head.setUint16(12, 0x21, true); // DOS 1980-01-01
    head.setUint32(14, crc, true);
    head.setUint32(18, bytes.length, true);
    head.setUint32(22, bytes.length, true);
    head.setUint16(26, name.length, true);
    entries.push(local, name, bytes);

    const central = new Uint8Array(46);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    central.set(local.subarray(4, 28), 6);
    c.setUint32(42, offset, true);
    directory.push(central, name);
    directorySize += central.length + name.length;
    offset += local.length + name.length + bytes.length;
  }
  const end = new Uint8Array(22);
  const trailer = new DataView(end.buffer);
  trailer.setUint32(0, 0x06054b50, true);
  trailer.setUint16(8, files.length, true);
  trailer.setUint16(10, files.length, true);
  trailer.setUint32(12, directorySize, true);
  trailer.setUint32(16, offset, true);
  return new Blob([...entries, ...directory, end], {type: 'application/zip'});
}

byId('offline').addEventListener('click', () => {
  if (!unlockedFiles) return;
  const link = document.createElement('a');
  const url = URL.createObjectURL(zip(unlockedFiles));
  link.href = url;
  link.download = 'Calendar-offline.zip';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
