/* eslint-disable no-console */
/**
 * 브라우저(Playwright Chromium) 안에서 api/care.js 를 그대로 실행하기 위한 Node crypto 축소 셤.
 * Node 내장 모듈이 없는 테스트 페이지에서만 쓴다. 운영(Vercel)은 진짜 Node crypto 를 쓴다.
 * 지원: createHash('sha256').update().digest('hex'|없음), createHmac('sha256', key).update().digest('hex'),
 *       timingSafeEqual(Uint8Array, Uint8Array), randomBytes(n).toString('hex')
 */
(function () {
  'use strict';

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
        out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
      } else {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      }
    }
    return new Uint8Array(out);
  }

  function concat(list) {
    var total = 0, i;
    for (i = 0; i < list.length; i++) total += list[i].length;
    var out = new Uint8Array(total);
    var off = 0;
    for (i = 0; i < list.length; i++) { out.set(list[i], off); off += list[i].length; }
    return out;
  }

  function toHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  }

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256Bytes(input) {
    var bytes = typeof input === 'string' ? utf8Bytes(input) : (input instanceof Uint8Array ? input : new Uint8Array(input));
    var l = bytes.length;
    var paddedLen = (((l + 9 + 63) >> 6) << 6);
    var p = new Uint8Array(paddedLen);
    p.set(bytes);
    p[l] = 0x80;
    var bitLen = l * 8;
    var hi = Math.floor(bitLen / 0x100000000);
    var lo = bitLen >>> 0;
    p[paddedLen - 8] = (hi >>> 24) & 255;
    p[paddedLen - 7] = (hi >>> 16) & 255;
    p[paddedLen - 6] = (hi >>> 8) & 255;
    p[paddedLen - 5] = hi & 255;
    p[paddedLen - 4] = (lo >>> 24) & 255;
    p[paddedLen - 3] = (lo >>> 16) & 255;
    p[paddedLen - 2] = (lo >>> 8) & 255;
    p[paddedLen - 1] = lo & 255;

    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Uint32Array(64);
    for (var off = 0; off < paddedLen; off += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        w[i] = ((p[off + i * 4] << 24) | (p[off + i * 4 + 1] << 16) | (p[off + i * 4 + 2] << 8) | p[off + i * 4 + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
        var s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (i = 0; i < 64; i++) {
        var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    var out = new Uint8Array(32);
    [h0, h1, h2, h3, h4, h5, h6, h7].forEach(function (v, idx) {
      out[idx * 4] = (v >>> 24) & 255;
      out[idx * 4 + 1] = (v >>> 16) & 255;
      out[idx * 4 + 2] = (v >>> 8) & 255;
      out[idx * 4 + 3] = v & 255;
    });
    return out;
  }

  function hmacSha256(keyBytes, msgBytes) {
    var block = 64;
    var k = keyBytes.length > block ? sha256Bytes(keyBytes) : keyBytes;
    var kp = new Uint8Array(block);
    kp.set(k);
    var oKey = new Uint8Array(block), iKey = new Uint8Array(block);
    for (var i = 0; i < block; i++) { oKey[i] = kp[i] ^ 0x5c; iKey[i] = kp[i] ^ 0x36; }
    return sha256Bytes(concat([oKey, sha256Bytes(concat([iKey, msgBytes]))]));
  }

  function asBytes(v) {
    if (v instanceof Uint8Array) return v;
    return utf8Bytes(String(v == null ? '' : v));
  }

  /* ── AES-256-GCM (Node createCipheriv/createDecipheriv('aes-256-gcm') 대체 · 테스트 셤 전용) ── */
  function gfMul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      var hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b;
      b >>= 1;
    }
    return p;
  }
  function gfInv(a) {
    if (!a) return 0;
    var r = 1;
    for (var i = 0; i < 254; i++) r = gfMul(r, a);
    return r;
  }
  var SBOX = new Uint8Array(256);
  (function () {
    for (var i = 0; i < 256; i++) {
      var inv = gfInv(i), s = inv;
      for (var k = 1; k <= 4; k++) s ^= ((inv << k) | (inv >> (8 - k))) & 0xff;
      SBOX[i] = s ^ 0x63;
    }
  })();
  var RCON = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40];
  function aesExpandKey(key) {
    if (key.length !== 32) throw new Error('shim: aes-256-gcm needs a 32-byte key');
    var w = new Uint32Array(60);
    for (var i = 0; i < 8; i++) w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
    function subWord(x) {
      return ((SBOX[(x >>> 24) & 255] << 24) | (SBOX[(x >>> 16) & 255] << 16) | (SBOX[(x >>> 8) & 255] << 8) | SBOX[x & 255]) >>> 0;
    }
    for (var j = 8; j < 60; j++) {
      var t = w[j - 1];
      if (j % 8 === 0) t = (subWord(((t << 8) | (t >>> 24)) >>> 0) ^ (RCON[j / 8] << 24)) >>> 0;
      else if (j % 8 === 4) t = subWord(t);
      w[j] = (w[j - 8] ^ t) >>> 0;
    }
    return w;
  }
  function aesEncryptBlock(w, input) {
    var s = new Uint8Array(input);
    function ark(round) {
      for (var c = 0; c < 4; c++) {
        var k = w[round * 4 + c];
        s[4 * c] ^= (k >>> 24) & 255; s[4 * c + 1] ^= (k >>> 16) & 255; s[4 * c + 2] ^= (k >>> 8) & 255; s[4 * c + 3] ^= k & 255;
      }
    }
    function subShift() {
      var t = new Uint8Array(16);
      // ShiftRows: row r shifts left by r (column-major indexing)
      for (var c = 0; c < 4; c++) {
        for (var r = 0; r < 4; r++) t[4 * c + r] = SBOX[s[4 * ((c + r) % 4) + r]];
      }
      s.set(t);
    }
    function mix() {
      for (var c = 0; c < 4; c++) {
        var a0 = s[4 * c], a1 = s[4 * c + 1], a2 = s[4 * c + 2], a3 = s[4 * c + 3];
        s[4 * c] = gfMul(a0, 2) ^ gfMul(a1, 3) ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ gfMul(a1, 2) ^ gfMul(a2, 3) ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ gfMul(a2, 2) ^ gfMul(a3, 3);
        s[4 * c + 3] = gfMul(a0, 3) ^ a1 ^ a2 ^ gfMul(a3, 2);
      }
    }
    ark(0);
    for (var r = 1; r <= 13; r++) { subShift(); mix(); ark(r); }
    subShift(); ark(14);
    return s;
  }
  function toWords(b) {
    return [((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0, ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0, ((b[8] << 24) | (b[9] << 16) | (b[10] << 8) | b[11]) >>> 0, ((b[12] << 24) | (b[13] << 16) | (b[14] << 8) | b[15]) >>> 0];
  }
  function fromWords(w) {
    var o = new Uint8Array(16);
    for (var i = 0; i < 4; i++) { o[4 * i] = (w[i] >>> 24) & 255; o[4 * i + 1] = (w[i] >>> 16) & 255; o[4 * i + 2] = (w[i] >>> 8) & 255; o[4 * i + 3] = w[i] & 255; }
    return o;
  }
  function ghashMul(x, y) {
    var z = [0, 0, 0, 0], v = y.slice();
    for (var i = 0; i < 128; i++) {
      if ((x[i >> 5] >>> (31 - (i & 31))) & 1) { z[0] ^= v[0]; z[1] ^= v[1]; z[2] ^= v[2]; z[3] ^= v[3]; }
      var lsb = v[3] & 1;
      v[3] = ((v[3] >>> 1) | ((v[2] & 1) << 31)) >>> 0;
      v[2] = ((v[2] >>> 1) | ((v[1] & 1) << 31)) >>> 0;
      v[1] = ((v[1] >>> 1) | ((v[0] & 1) << 31)) >>> 0;
      v[0] = v[0] >>> 1;
      if (lsb) v[0] = (v[0] ^ 0xe1000000) >>> 0;
    }
    return z;
  }
  function ghashUpdate(hWords, acc, data) {
    for (var off = 0; off < data.length; off += 16) {
      var blk = new Uint8Array(16);
      blk.set(data.subarray(off, Math.min(off + 16, data.length)));
      var bw = toWords(blk);
      acc[0] ^= bw[0]; acc[1] ^= bw[1]; acc[2] ^= bw[2]; acc[3] ^= bw[3];
      acc = ghashMul(acc, hWords);
    }
    return acc;
  }
  function gcmTag(w, iv, aad, ct) {
    var hWords = toWords(aesEncryptBlock(w, new Uint8Array(16)));
    var acc = [0, 0, 0, 0];
    acc = ghashUpdate(hWords, acc, aad);
    acc = ghashUpdate(hWords, acc, ct);
    var lenBlk = new Uint8Array(16);
    var aBits = aad.length * 8, cBits = ct.length * 8;
    // AAD/CT 길이는 각각 16바이트 경계로 채워 GHASH 에 들어간다 — ghashUpdate 가 마지막 블록을 0 패딩한다
    var hi = Math.floor(aBits / 0x100000000), lo = aBits >>> 0;
    lenBlk[0] = (hi >>> 24) & 255; lenBlk[1] = (hi >>> 16) & 255; lenBlk[2] = (hi >>> 8) & 255; lenBlk[3] = hi & 255;
    lenBlk[4] = (lo >>> 24) & 255; lenBlk[5] = (lo >>> 16) & 255; lenBlk[6] = (lo >>> 8) & 255; lenBlk[7] = lo & 255;
    hi = Math.floor(cBits / 0x100000000); lo = cBits >>> 0;
    lenBlk[8] = (hi >>> 24) & 255; lenBlk[9] = (hi >>> 16) & 255; lenBlk[10] = (hi >>> 8) & 255; lenBlk[11] = hi & 255;
    lenBlk[12] = (lo >>> 24) & 255; lenBlk[13] = (lo >>> 16) & 255; lenBlk[14] = (lo >>> 8) & 255; lenBlk[15] = lo & 255;
    acc = ghashUpdate(hWords, acc, lenBlk);
    var j0 = new Uint8Array(16);
    j0.set(iv); j0[15] = 1;
    var e0 = aesEncryptBlock(w, j0);
    var sw = fromWords(acc);
    var tag = new Uint8Array(16);
    for (var i = 0; i < 16; i++) tag[i] = sw[i] ^ e0[i];
    return tag;
  }
  function gcmCtr(w, iv, data) {
    var out = new Uint8Array(data.length);
    var ctr = new Uint8Array(16);
    ctr.set(iv); ctr[15] = 2;
    for (var off = 0; off < data.length; off += 16) {
      var ks = aesEncryptBlock(w, ctr);
      var n = Math.min(16, data.length - off);
      for (var i = 0; i < n; i++) out[off + i] = data[off + i] ^ ks[i];
      for (var c = 15; c >= 12; c--) { ctr[c] = (ctr[c] + 1) & 255; if (ctr[c] !== 0) break; }
    }
    return out;
  }
  function makeGcm(mode, key, iv) {
    var k = key instanceof Uint8Array ? key : new Uint8Array(key);
    var v = iv instanceof Uint8Array ? iv : new Uint8Array(iv);
    if (v.length !== 12) throw new Error('shim: aes-256-gcm needs a 12-byte iv');
    var w = aesExpandKey(k);
    var aad = new Uint8Array(0);
    var tag = null;
    var ctr = new Uint8Array(16);
    ctr.set(v); ctr[15] = 2;
    var acc = [0, 0, 0, 0];
    var hWords = null;
    var total = 0;
    function ctrXor(input) {
      var out = new Uint8Array(input.length);
      for (var off = 0; off < input.length; off += 16) {
        var ks = aesEncryptBlock(w, ctr);
        var n = Math.min(16, input.length - off);
        for (var i = 0; i < n; i++) out[off + i] = input[off + i] ^ ks[i];
        for (var c = 15; c >= 12; c--) { ctr[c] = (ctr[c] + 1) & 255; if (ctr[c] !== 0) break; }
      }
      return out;
    }
    function absorb(ctBytes) {
      if (!hWords) {
        hWords = toWords(aesEncryptBlock(w, new Uint8Array(16)));
        acc = ghashUpdate(hWords, acc, aad);
      }
      acc = ghashUpdate(hWords, acc, ctBytes);
      total += ctBytes.length;
    }
    function finishTag() {
      if (!hWords) { hWords = toWords(aesEncryptBlock(w, new Uint8Array(16))); acc = ghashUpdate(hWords, acc, aad); }
      var lenBlk = new Uint8Array(16);
      var aBits = aad.length * 8, cBits = total * 8;
      var hi = Math.floor(aBits / 0x100000000), lo = aBits >>> 0;
      lenBlk[0] = (hi >>> 24) & 255; lenBlk[1] = (hi >>> 16) & 255; lenBlk[2] = (hi >>> 8) & 255; lenBlk[3] = hi & 255;
      lenBlk[4] = (lo >>> 24) & 255; lenBlk[5] = (lo >>> 16) & 255; lenBlk[6] = (lo >>> 8) & 255; lenBlk[7] = lo & 255;
      hi = Math.floor(cBits / 0x100000000); lo = cBits >>> 0;
      lenBlk[8] = (hi >>> 24) & 255; lenBlk[9] = (hi >>> 16) & 255; lenBlk[10] = (hi >>> 8) & 255; lenBlk[11] = hi & 255;
      lenBlk[12] = (lo >>> 24) & 255; lenBlk[13] = (lo >>> 16) & 255; lenBlk[14] = (lo >>> 8) & 255; lenBlk[15] = lo & 255;
      acc = ghashUpdate(hWords, acc, lenBlk);
      var j0 = new Uint8Array(16);
      j0.set(v); j0[15] = 1;
      var e0 = aesEncryptBlock(w, j0);
      var sw = fromWords(acc);
      var out = new Uint8Array(16);
      for (var i = 0; i < 16; i++) out[i] = sw[i] ^ e0[i];
      return out;
    }
    return {
      setAAD: function (b) { if (aad.length || total) throw new Error('shim: setAAD must come before update'); aad = asBytes(b); return this; },
      setAuthTag: function (b) { tag = asBytes(b); return this; },
      update: function (data) {
        var input = asBytes(data);
        var out = ctrXor(input);
        absorb(mode === 'enc' ? out : input);
        return out;
      },
      final: function () {
        if (mode === 'enc') { tag = finishTag(); return new Uint8Array(0); }
        var expected = finishTag();
        if (!tag || tag.length !== 16 || !hmacSafeEq(tag, expected)) throw new Error('Unsupported state or unable to authenticate data');
        return new Uint8Array(0);
      },
      getAuthTag: function () { return tag || new Uint8Array(16); }
    };
  }
  function hmacSafeEq(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var d = 0;
    for (var i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
  }

  window.require = function (name) {
    if (name !== 'crypto') throw new Error('care test shim only provides crypto (got ' + name + ')');
    return {
      createHash: function (alg) {
        if (String(alg).toLowerCase() !== 'sha256') throw new Error('shim: unsupported hash ' + alg);
        var parts = [];
        return {
          update: function (s) { parts.push(asBytes(s)); return this; },
          digest: function (enc) {
            var d = sha256Bytes(concat(parts));
            return enc === 'hex' ? toHex(d) : d;
          }
        };
      },
      createHmac: function (alg, key) {
        if (String(alg).toLowerCase() !== 'sha256') throw new Error('shim: unsupported hmac ' + alg);
        var parts = [];
        var keyBytes = asBytes(key);
        return {
          update: function (s) { parts.push(asBytes(s)); return this; },
          digest: function (enc) {
            var d = hmacSha256(keyBytes, concat(parts));
            return enc === 'hex' ? toHex(d) : d;
          }
        };
      },
      timingSafeEqual: function (a, b) {
        if (!a || !b || a.length !== b.length) return false;
        var diff = 0;
        for (var i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
        return diff === 0;
      },
      randomBytes: function (n) {
        var a = new Uint8Array(n);
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') window.crypto.getRandomValues(a);
        else for (var i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256); // 테스트 셤 전용 대체
        var hex = toHex(a);
        return { length: n, toString: function () { return hex; } };
      },
      createCipheriv: function (alg, key, iv) {
        if (String(alg).toLowerCase() !== 'aes-256-gcm') throw new Error('shim: unsupported cipher ' + alg);
        return makeGcm('enc', key, iv);
      },
      createDecipheriv: function (alg, key, iv) {
        if (String(alg).toLowerCase() !== 'aes-256-gcm') throw new Error('shim: unsupported decipher ' + alg);
        return makeGcm('dec', key, iv);
      }
    };
  };

  window.__DOT_CARE_SHIM = {
    sha256Hex: function (s) { return toHex(sha256Bytes(utf8Bytes(String(s)))); },
    hmacHex: function (key, msg) { return toHex(hmacSha256(utf8Bytes(String(key)), utf8Bytes(String(msg)))); }
  };
})();
