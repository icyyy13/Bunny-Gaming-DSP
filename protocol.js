// "TTGK" DSP protocol (Bunny for Gaming, Stargate II, Space II, ...), ported from the Android app's StarGate2Command.
// Every packet is a 64-byte HID report; byte 0 (0x4B) is the vendor report ID.
(function (root) {
  const REPORT_ID = 0x4B;
  const BANDS = 8;
  const FS = 96000; // sample rate the app designs filters for
  const PRESET_TAG_CUSTOM = 20; // the app's "custom effect" index, stored in byte 36 of each band
  const LIMITS = { freq: [20, 20000], gain: [-10, 10], q: [0.1, 5], preamp: [-8, 4] };

  const packet = (...head) => { const p = new Uint8Array(64); p.set(head); return p; };
  const CMD = {
    firmware: () => packet(0x4B, 0x80, 0x0C),
    readBand: i => packet(0x4B, 0x80, 0x09, 0x1F, 0x00, i),
    readPreamp: () => packet(0x4B, 0x80, 0x03, 0x02, 0x00, 0x00),
    writePreamp: db => packet(0x4B, 0x01, 0x03, 0x02, 0x00, db & 0xFF),
    // The app sends both, 400 ms apart, to commit the current registers to flash.
    saveA: () => packet(0x4B, 0x01, 0x0A, 0x04, 0x00, 0x00, 0xFF, 0xFF),
    saveB: () => packet(0x4B, 0x01, 0x01),
  };

  // RBJ peaking biquad, normalized by a0: [b0, b1, b2, a1, a2]
  function peakCoefficients(gain, freq, q) {
    const A = Math.pow(10, gain / 40), w = 2 * Math.PI * freq / FS, alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha / A;
    return [(1 + alpha * A) / a0, -2 * Math.cos(w) / a0, (1 - alpha * A) / a0, -2 * Math.cos(w) / a0, (1 - alpha / A) / a0];
  }

  function writeBand(i, band, tag = PRESET_TAG_CUSTOM) {
    const p = packet(0x4B, 0x01, 0x09, 0x18, 0x00, i);
    const v = new DataView(p.buffer);
    peakCoefficients(band.gain, band.freq, band.q).forEach((c, k) => {
      const s = c * 2 ** 30 * (k >= 3 ? -1 : 1); // device expects a1/a2 negated, Q2.30
      v.setInt32(8 + k * 4, Number.isFinite(s) ? Math.round(s) : 0, true);
    });
    v.setUint16(28, Math.round(band.freq), true);
    v.setUint16(30, Math.round(band.q * 256), true); // 8.8 fixed
    v.setInt16(32, Math.round(band.gain * 256), true); // signed 8.8 fixed
    p[34] = band.type ?? 2;
    p[36] = tag;
    return p;
  }

  function parseBand(r) {
    const v = new DataView(r.buffer, r.byteOffset, r.byteLength);
    return {
      freq: v.getUint16(28, true),
      q: Math.round(v.getUint16(30, true) / 256 * 100) / 100,
      gain: Math.round(v.getInt16(32, true) / 256 * 10) / 10,
      type: r[34],
    };
  }
  const parsePreamp = r => (r[5] << 24) >> 24;
  const parseFirmware = r => 'V' + String.fromCharCode(...r.slice(4, 7)).replace(/\0/g, '');

  // Reply matches a request when command bytes 1-2 (and the band index for band reads) agree.
  const replyMatches = (req, r) => r[1] === req[1] && r[2] === req[2] && (req[2] !== 0x09 || r[5] === req[5]);

  // Magnitude response in dB of the whole chain at frequency f.
  function responseDb(bands, preamp, f) {
    const w = 2 * Math.PI * f / FS;
    let db = preamp;
    for (const b of bands) {
      const [b0, b1, b2, a1, a2] = peakCoefficients(b.gain, b.freq, b.q);
      const re = (x0, x1, x2) => x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w);
      const im = (x1, x2) => -(x1 * Math.sin(w) + x2 * Math.sin(2 * w));
      const num = re(b0, b1, b2) ** 2 + im(b1, b2) ** 2, den = re(1, a1, a2) ** 2 + im(a1, a2) ** 2;
      db += 10 * Math.log10(num / den);
    }
    return db;
  }

  // Preset API curve "gain freq q gain freq q ..." + filter types "2 2 2 2 4 ..." -> 8 bands.
  // 5-band curves are padded with flat bands the same way the app does.
  function presetBands(eqData, iirStr) {
    const n = eqData.trim().split(/\s+/).map(Number), types = (iirStr || '').trim().split(/\s+/).map(Number);
    const bands = [];
    for (let i = 0; i + 2 < n.length && bands.length < BANDS; i += 3) bands.push({ gain: n[i], freq: Math.round(n[i + 1]), q: n[i + 2] });
    while (bands.length < BANDS) bands.push({ gain: 0, freq: 20, q: 0.75 });
    return bands.map((b, i) => ({ ...b, type: Number.isInteger(types[i]) ? types[i] : 2 }));
  }

  const api = { REPORT_ID, BANDS, LIMITS, CMD, writeBand, parseBand, parsePreamp, parseFirmware, replyMatches, responseDb, peakCoefficients, presetBands };
  if (typeof module !== 'undefined') module.exports = api; else root.TTGK = api;
})(this);
