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
      }
    };
  };

  window.__DOT_CARE_SHIM = {
    sha256Hex: function (s) { return toHex(sha256Bytes(utf8Bytes(String(s)))); },
    hmacHex: function (key, msg) { return toHex(hmacSha256(utf8Bytes(String(key)), utf8Bytes(String(msg)))); }
  };
})();
