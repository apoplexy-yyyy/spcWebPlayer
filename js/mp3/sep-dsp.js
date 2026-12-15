// STFT / inverse STFT for the separation models, matching torch.stft / torch.istft (center=True, reflect padding,
// periodic Hann window). FFT of any length: radix-2 for powers of two, Bluestein otherwise (MDX uses 7680 / 5120).
(function (g) {
  'use strict';

  class Radix2 {
    constructor(n) {
      this.n = n;
      const bits = Math.round(Math.log2(n));
      this.rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
        this.rev[i] = r;
      }
      this.cos = new Float64Array(n / 2);
      this.sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        this.cos[i] = Math.cos((2 * Math.PI * i) / n);
        this.sin[i] = Math.sin((2 * Math.PI * i) / n);
      }
    }

    // In place. Forward: X[k] = sum x[j] e^(-2 pi i jk/n). Inverse includes the 1/n.
    transform(re, im, inverse) {
      const n = this.n, rev = this.rev, cos = this.cos, sin = this.sin;
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      const sgn = inverse ? 1 : -1;
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = 0, k = 0; j < half; j++, k += step) {
            const a = i + j, b = a + half;
            const c = cos[k], s = sgn * sin[k];
            const tr = re[b] * c - im[b] * s;
            const ti = re[b] * s + im[b] * c;
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
      if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
    }
  }

  class FFT {
    constructor(n) {
      this.n = n;
      if ((n & (n - 1)) === 0) { this.r2 = new Radix2(n); return; }
      let m = 1;
      while (m < 2 * n - 1) m <<= 1;
      this.m = m;
      this.r2 = new Radix2(m);
      // chirp w[k] = e^(-i pi k^2 / n); X[k] = w[k] * ((x w) conv conj(w))[k]
      this.wr = new Float64Array(n); this.wi = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        const a = (Math.PI * ((k * k) % (2 * n))) / n;
        this.wr[k] = Math.cos(a); this.wi[k] = -Math.sin(a);
      }
      this.br = new Float64Array(m); this.bi = new Float64Array(m);
      this.br[0] = this.wr[0]; this.bi[0] = -this.wi[0];
      for (let k = 1; k < n; k++) {
        this.br[k] = this.br[m - k] = this.wr[k];
        this.bi[k] = this.bi[m - k] = -this.wi[k];
      }
      this.r2.transform(this.br, this.bi, false);
      this.ar = new Float64Array(m); this.ai = new Float64Array(m);
    }

    forward(re, im) {
      if (!this.m) { this.r2.transform(re, im, false); return; }
      const { n, m, ar, ai, wr, wi, br, bi } = this;
      for (let j = 0; j < n; j++) {
        ar[j] = re[j] * wr[j] - im[j] * wi[j];
        ai[j] = re[j] * wi[j] + im[j] * wr[j];
      }
      ar.fill(0, n); ai.fill(0, n);
      this.r2.transform(ar, ai, false);
      for (let j = 0; j < m; j++) {
        const r = ar[j] * br[j] - ai[j] * bi[j];
        ai[j] = ar[j] * bi[j] + ai[j] * br[j];
        ar[j] = r;
      }
      this.r2.transform(ar, ai, true);
      for (let k = 0; k < n; k++) {
        re[k] = ar[k] * wr[k] - ai[k] * wi[k];
        im[k] = ar[k] * wi[k] + ai[k] * wr[k];
      }
    }

    // x[j] = (1/n) sum X[k] e^(+2 pi i jk/n)
    inverse(re, im) {
      const n = this.n;
      for (let i = 0; i < n; i++) im[i] = -im[i];
      this.forward(re, im);
      for (let i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n; }
    }
  }

  const plans = new Map();
  function plan(n) {
    if (!plans.has(n)) {
      const win = new Float64Array(n);
      for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); // periodic Hann
      plans.set(n, { fft: new FFT(n), win, re: new Float64Array(n), im: new Float64Array(n) });
    }
    return plans.get(n);
  }

  // torch-style reflect padding (the edge sample is not repeated)
  function reflectPad(x, left, right) {
    const n = x.length, out = new Float32Array(left + n + right);
    for (let i = 0; i < left; i++) out[i] = x[Math.min(left - i, n - 1)];
    out.set(x, left);
    for (let i = 0; i < right; i++) out[left + n + i] = x[Math.max(0, n - 2 - i)];
    return out;
  }

  // STFT of an already padded signal. Writes frames [first, first+frames) and bins [0, bins) as
  // out[reBase + b*stride + f] / out[imBase + b*stride + f], scaled by `scale`.
  function stft(x, nfft, hop, first, frames, bins, scale, out, reBase, imBase, stride) {
    const p = plan(nfft), re = p.re, im = p.im, win = p.win;
    for (let f = 0; f < frames; f++) {
      const s = (first + f) * hop;
      for (let j = 0; j < nfft; j++) { re[j] = x[s + j] * win[j]; im[j] = 0; }
      p.fft.forward(re, im);
      for (let b = 0; b < bins; b++) {
        out[reBase + b * stride + f] = re[b] * scale;
        out[imBase + b * stride + f] = im[b] * scale;
      }
    }
  }

  // Inverse STFT: `frames` frames; frame f takes bins [0, bins) from spec (same layout as stft) when
  // srcFirst <= f < srcFirst + srcFrames, else zeros. Returns the overlap-added signal divided by the window
  // power, of length (frames-1)*hop + nfft (the caller cuts off the centre padding).
  function istft(spec, reBase, imBase, stride, bins, srcFirst, srcFrames, frames, nfft, hop, scale) {
    const p = plan(nfft), re = p.re, im = p.im, win = p.win;
    const len = (frames - 1) * hop + nfft;
    const out = new Float32Array(len), wsum = new Float32Array(len);
    const half = nfft / 2;
    for (let f = 0; f < frames; f++) {
      const s = f * hop;
      const src = f - srcFirst;
      if (src >= 0 && src < srcFrames) {
        re.fill(0); im.fill(0);
        for (let b = 0; b < bins && b <= half; b++) {
          re[b] = spec[reBase + b * stride + src];
          im[b] = spec[imBase + b * stride + src];
        }
        im[0] = 0; im[half] = 0;
        for (let b = 1; b < half; b++) { re[nfft - b] = re[b]; im[nfft - b] = -im[b]; }
        p.fft.inverse(re, im);
        for (let j = 0; j < nfft; j++) out[s + j] += re[j] * win[j] * scale;
      }
      for (let j = 0; j < nfft; j++) wsum[s + j] += win[j] * win[j];
    }
    for (let i = 0; i < len; i++) if (wsum[i] > 1e-8) out[i] /= wsum[i];
    return out;
  }

  g.SepDSP = { FFT, reflectPad, stft, istft };
})(self);
