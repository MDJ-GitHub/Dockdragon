// Fingerprint shield: canvas and audio readouts are altered a little, so a
// script that hashes them gets a value that is not the real one. It is its own
// feature in its own files:
//   FingerprintShield.sys.mjs      this file: the script, and registering the actor
//   DockdragonShieldChild.sys.mjs  the page actor that runs the script in each page
// Switch it off with the pref dockdragon.privacy.shield = false.
//
// How: the noise is small (canvas: one colour channel of about 1 pixel in 25 is
// off by 1; audio: samples change by about 0.005 %), and it is the same every
// time for one site in one session, because noise that changes on every read
// is itself a sign that a privacy tool is in use. A different site, or a new
// session, gets different noise.
//
// Reads that are patched: getImageData, toDataURL, toBlob (canvas) and
// getChannelData, copyFromChannel, the analyser's getFloat... methods (audio).
// Canvases under 64 pixels and over 8 million are left alone. Not covered:
// workers (OffscreenCanvas, audio in a worker).

// The script is a function so that it can be tested; it is sent to the page as
// text, so it must not use anything from outside itself.
export function shieldScript(window, seed) {
  const hash = (a, b) => {
    let h = (a ^ Math.imul(b | 0, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  };
  const unit = (a, b) => hash(a, b) / 4294967296;

  // ---- canvas ----
  const noisePixels = (data, salt) => {
    const length = data.length;
    let pos = hash(seed, salt) % 40;
    while (pos * 4 < length) {
      const at = pos * 4;
      if (data[at + 3] !== 0) {
        const h = hash(seed ^ salt, pos);
        const channel = h % 3;
        const value = data[at + channel] + (h & 8 ? 1 : -1);
        data[at + channel] = value < 0 ? 1 : value > 255 ? 254 : value;
      }
      pos += 8 + (hash(seed, pos + 7) % 32);
    }
  };

  try {
    const ctx2d = window.CanvasRenderingContext2D?.prototype;
    const canvasProto = window.HTMLCanvasElement?.prototype;
    if (ctx2d && canvasProto) {
      const origGetImageData = ctx2d.getImageData;
      const origDrawImage = ctx2d.drawImage;
      const origPutImageData = ctx2d.putImageData;
      const origGetContext = canvasProto.getContext;
      const origToDataURL = canvasProto.toDataURL;
      const origToBlob = canvasProto.toBlob;
      const origCreateElement = window.Document.prototype.createElement;

      // A noised copy of a canvas, or null when it should be left alone.
      const noisedCopy = canvas => {
        const w = canvas.width;
        const h = canvas.height;
        if (w * h < 64 || w * h > 8000000) {
          return null;
        }
        const copy = origCreateElement.call(window.document, "canvas");
        copy.width = w;
        copy.height = h;
        const context = origGetContext.call(copy, "2d");
        origDrawImage.call(context, canvas, 0, 0);
        const image = origGetImageData.call(context, 0, 0, w, h);
        noisePixels(image.data, hash(w, h));
        origPutImageData.call(context, image, 0, 0);
        return copy;
      };

      ctx2d.getImageData = function getImageData(...args) {
        const image = origGetImageData.apply(this, args);
        try {
          if (image.width * image.height >= 64) {
            noisePixels(image.data, hash(image.width, image.height));
          }
        } catch (e) {
          // return it as it is
        }
        return image;
      };
      canvasProto.toDataURL = function toDataURL(...args) {
        try {
          const copy = noisedCopy(this);
          if (copy) {
            return origToDataURL.apply(copy, args);
          }
        } catch (e) {
          // fall through to the real one
        }
        return origToDataURL.apply(this, args);
      };
      canvasProto.toBlob = function toBlob(...args) {
        try {
          const copy = noisedCopy(this);
          if (copy) {
            return origToBlob.apply(copy, args);
          }
        } catch (e) {
          // fall through to the real one
        }
        return origToBlob.apply(this, args);
      };
    }
  } catch (e) {
    // canvas left as it is
  }

  // ---- audio ----
  const MAX_SAMPLES = 1000000;
  const noiseSamples = (samples, salt) => {
    if (samples.length > MAX_SAMPLES) {
      return;
    }
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i];
      if (value !== 0) {
        samples[i] = value * (1 + (unit(salt, i) - 0.5) * 1e-4);
      }
    }
  };

  try {
    const bufferProto = window.AudioBuffer?.prototype;
    if (bufferProto) {
      const origGetChannelData = bufferProto.getChannelData;
      const origCopyFromChannel = bufferProto.copyFromChannel;
      const done = new WeakMap(); // buffer -> channels already noised
      bufferProto.getChannelData = function getChannelData(channel) {
        const samples = origGetChannelData.call(this, channel);
        try {
          let channels = done.get(this);
          if (!channels) {
            channels = new Set();
            done.set(this, channels);
          }
          if (!channels.has(channel)) {
            channels.add(channel);
            noiseSamples(samples, hash(seed, channel + 1));
          }
        } catch (e) {
          // return it as it is
        }
        return samples;
      };
      if (origCopyFromChannel) {
        bufferProto.copyFromChannel = function copyFromChannel(destination, channel, start) {
          try {
            this.getChannelData(channel); // makes sure the channel is noised once
          } catch (e) {
            // copy it as it is
          }
          return origCopyFromChannel.call(this, destination, channel, start);
        };
      }
    }
    const analyserProto = window.AnalyserNode?.prototype;
    if (analyserProto) {
      for (const [name, scale] of [
        ["getFloatFrequencyData", 1e-3],
        ["getFloatTimeDomainData", 1e-4],
      ]) {
        const original = analyserProto[name];
        if (!original) {
          continue;
        }
        analyserProto[name] = function (array) {
          const result = original.call(this, array);
          try {
            if (array.length <= MAX_SAMPLES) {
              for (let i = 0; i < array.length; i++) {
                array[i] += (unit(seed + 17, i) - 0.5) * scale;
              }
            }
          } catch (e) {
            // leave it
          }
          return result;
        };
      }
    }
  } catch (e) {
    // audio left as it is
  }
}

export const FingerprintShield = {
  // Called once at startup from DockdragonStartup.
  register() {
    try {
      ChromeUtils.registerWindowActor("DockdragonShield", {
        child: {
          esModuleURI: "resource:///modules/dockdragon/DockdragonShieldChild.sys.mjs",
          events: { DOMDocElementInserted: {} },
        },
        allFrames: true,
        matches: ["http://*/*", "https://*/*"],
      });
    } catch (e) {
      if (!/already/i.test(String(e))) {
        console.error("[Dockdragon] fingerprint shield: could not register", e);
      }
    }
  },
};
