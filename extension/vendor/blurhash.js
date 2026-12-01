/* ------------------------------------------------------------------
   closet \u00b7 lib/blurhash.js
   BlurHash, encode and decode, in about two hundred lines and no
   dependencies. A 4\u00d73 hash is ~30 characters, which is cheap enough
   to sit inside entries.json next to the entry it describes.

   Why it is here: the canvas currently paints a white box, loads a
   700 KB JPEG, and reflows the whole masonry when it lands. With a
   hash the frame is the right colour and the right shape before the
   network is touched.

   Reference: github.com/woltapp/blurhash \u2014 the algorithm is a
   discrete cosine transform over a handful of basis functions.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var ALPHABET =
    '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';

  function encode83(value, length) {
    var out = '';
    for (var i = 1; i <= length; i++) {
      var digit = Math.floor(value / Math.pow(83, length - i)) % 83;
      out += ALPHABET[digit];
    }
    return out;
  }

  function decode83(str) {
    var value = 0;
    for (var i = 0; i < str.length; i++) {
      var idx = ALPHABET.indexOf(str[i]);
      if (idx === -1) throw new Error('blurhash: bad character ' + str[i]);
      value = value * 83 + idx;
    }
    return value;
  }

  /* ---------- colour space ----------
     The transform has to happen in linear light or the average of a
     black and a white pixel comes out far too dark. */

  function sRGBToLinear(value) {
    var v = value / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  function linearTosRGB(value) {
    var v = Math.max(0, Math.min(1, value));
    return v <= 0.0031308
      ? Math.round(v * 12.92 * 255 + 0.5)
      : Math.round((1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255 + 0.5);
  }

  function signPow(value, exp) {
    return (value < 0 ? -1 : 1) * Math.pow(Math.abs(value), exp);
  }

  /* ---------- encode ----------
     pixels: RGBA Uint8ClampedArray, as ctx.getImageData().data  */

  function encode(pixels, width, height, componentX, componentY) {
    componentX = componentX || 4;
    componentY = componentY || 3;
    if (componentX < 1 || componentX > 9 || componentY < 1 || componentY > 9) {
      throw new Error('blurhash: components must be between 1 and 9');
    }

    var factors = [];
    for (var y = 0; y < componentY; y++) {
      for (var x = 0; x < componentX; x++) {
        var normalisation = x === 0 && y === 0 ? 1 : 2;
        var r = 0, g = 0, b = 0;
        for (var px = 0; px < width; px++) {
          for (var py = 0; py < height; py++) {
            var basis =
              normalisation *
              Math.cos((Math.PI * x * px) / width) *
              Math.cos((Math.PI * y * py) / height);
            var i = 4 * px + py * 4 * width;
            r += basis * sRGBToLinear(pixels[i]);
            g += basis * sRGBToLinear(pixels[i + 1]);
            b += basis * sRGBToLinear(pixels[i + 2]);
          }
        }
        var scale = 1 / (width * height);
        factors.push([r * scale, g * scale, b * scale]);
      }
    }

    var dc = factors[0];
    var ac = factors.slice(1);

    var hash = '';
    var sizeFlag = componentX - 1 + (componentY - 1) * 9;
    hash += encode83(sizeFlag, 1);

    var maximumValue;
    if (ac.length) {
      var actualMax = 0;
      for (var k = 0; k < ac.length; k++) {
        for (var c = 0; c < 3; c++) {
          actualMax = Math.max(actualMax, Math.abs(ac[k][c]));
        }
      }
      var quantisedMax = Math.max(0, Math.min(82, Math.floor(actualMax * 166 - 0.5)));
      maximumValue = (quantisedMax + 1) / 166;
      hash += encode83(quantisedMax, 1);
    } else {
      maximumValue = 1;
      hash += encode83(0, 1);
    }

    hash += encode83(encodeDC(dc), 4);
    for (var m = 0; m < ac.length; m++) {
      hash += encode83(encodeAC(ac[m], maximumValue), 2);
    }
    return hash;
  }

  function encodeDC(value) {
    return (
      (linearTosRGB(value[0]) << 16) +
      (linearTosRGB(value[1]) << 8) +
      linearTosRGB(value[2])
    );
  }

  function encodeAC(value, maximumValue) {
    var q = value.map(function (v) {
      return Math.max(0, Math.min(18, Math.floor(signPow(v / maximumValue, 0.5) * 9 + 9.5)));
    });
    return q[0] * 19 * 19 + q[1] * 19 + q[2];
  }

  /* ---------- decode ---------- */

  function isValid(hash) {
    if (!hash || hash.length < 6) return false;
    try {
      var sizeFlag = decode83(hash[0]);
      var numY = Math.floor(sizeFlag / 9) + 1;
      var numX = (sizeFlag % 9) + 1;
      return hash.length === 4 + 2 * numX * numY;
    } catch (e) {
      return false;
    }
  }

  function decode(hash, width, height, punch) {
    if (!isValid(hash)) throw new Error('blurhash: invalid hash');
    punch = punch || 1;

    var sizeFlag = decode83(hash[0]);
    var numY = Math.floor(sizeFlag / 9) + 1;
    var numX = (sizeFlag % 9) + 1;
    var quantisedMaximumValue = decode83(hash[1]);
    var maximumValue = (quantisedMaximumValue + 1) / 166;

    var colors = new Array(numX * numY);
    colors[0] = decodeDC(decode83(hash.substring(2, 6)));
    for (var i = 1; i < numX * numY; i++) {
      colors[i] = decodeAC(
        decode83(hash.substring(4 + i * 2, 6 + i * 2)),
        maximumValue * punch
      );
    }

    var pixels = new Uint8ClampedArray(width * height * 4);
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        var r = 0, g = 0, b = 0;
        for (var j = 0; j < numY; j++) {
          for (var k = 0; k < numX; k++) {
            var basis =
              Math.cos((Math.PI * x * k) / width) *
              Math.cos((Math.PI * y * j) / height);
            var color = colors[k + j * numX];
            r += color[0] * basis;
            g += color[1] * basis;
            b += color[2] * basis;
          }
        }
        var idx = 4 * x + y * 4 * width;
        pixels[idx] = linearTosRGB(r);
        pixels[idx + 1] = linearTosRGB(g);
        pixels[idx + 2] = linearTosRGB(b);
        pixels[idx + 3] = 255;
      }
    }
    return pixels;
  }

  function decodeDC(value) {
    return [
      sRGBToLinear(value >> 16),
      sRGBToLinear((value >> 8) & 255),
      sRGBToLinear(value & 255)
    ];
  }

  function decodeAC(value, maximumValue) {
    var quantR = Math.floor(value / (19 * 19));
    var quantG = Math.floor(value / 19) % 19;
    var quantB = value % 19;
    return [
      signPow((quantR - 9) / 9, 2.0) * maximumValue,
      signPow((quantG - 9) / 9, 2.0) * maximumValue,
      signPow((quantB - 9) / 9, 2.0) * maximumValue
    ];
  }

  /* ---------- the bit the card actually calls ----------
     Rendered small and stretched by CSS; 32\u00d732 is plenty for
     something that is about to be covered by a photograph. */

  var cache = new Map();

  function toDataURL(hash, size) {
    size = size || 32;
    var key = hash + '@' + size;
    if (cache.has(key)) return cache.get(key);

    var pixels = decode(hash, size, size);
    var canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    var ctx = canvas.getContext('2d');
    var data = ctx.createImageData(size, size);
    data.data.set(pixels);
    ctx.putImageData(data, 0, 0);

    var url = canvas.toDataURL('image/png');
    if (cache.size > 400) cache.clear();
    cache.set(key, url);
    return url;
  }

  var api = {
    encode: encode,
    decode: decode,
    isValid: isValid,
    toDataURL: toDataURL
  };

  global.ClosetBlur = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
