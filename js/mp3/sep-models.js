// Source-separation models that run in the browser (ONNX Runtime Web). Downloaded from Hugging Face on first use
// and kept in the browser's cache. Shared by the page (menu) and the worker (how to run each one).
(function (g) {
  'use strict';

  const HF = 'https://huggingface.co/';

  g.SEP_MODELS = [
    {
      id: 'htdemucs',
      kind: 'demucs',          // waveform + spectrogram in, time + frequency branches out (STFT done here)
      name: 'HTDemucs（4 パート）',
      note: 'ボーカル・ドラム・ベース・その他',
      stems: ['vocals', 'drums', 'bass', 'other'],
      order: ['drums', 'bass', 'other', 'vocals'], // the model's output order
      url: HF + 'Healthykid/htdemucs-onnx/resolve/main/htdemucs_htd_core_L343980_f16w.onnx',
      bytes: 90554649,
      backends: ['webgpu', 'wasm'],
      credit: 'Hybrid Transformer Demucs (Meta, MIT) — ONNX: Healthykid/htdemucs-onnx',
      page: HF + 'Healthykid/htdemucs-onnx',
    },
    {
      id: 'kimvocal2',
      kind: 'mdx',
      name: 'MDX-Net Kim Vocal 2（2 パート）',
      note: 'ボーカルと伴奏',
      stems: ['vocals', 'instrumental'],
      primary: 'vocals',
      nfft: 7680, dimF: 3072, compensate: 1.009,
      url: HF + 'aaatmy/uvr-mdx-net-onnx/resolve/main/Kim_Vocal_2.onnx',
      bytes: 66759214,
      backends: ['webgpu', 'wasm'],
      credit: 'Kim_Vocal_2 (KimberleyJensen) / MDX-Net (kuielab), distributed with Ultimate Vocal Remover — mirror: aaatmy/uvr-mdx-net-onnx',
      page: HF + 'aaatmy/uvr-mdx-net-onnx',
    },
    {
      id: 'vocft',
      kind: 'mdx',
      name: 'MDX-Net Voc FT（2 パート）',
      note: 'ボーカルと伴奏',
      stems: ['vocals', 'instrumental'],
      primary: 'vocals',
      nfft: 7680, dimF: 3072, compensate: 1.021,
      url: HF + 'aaatmy/uvr-mdx-net-onnx/resolve/main/UVR-MDX-NET-Voc_FT.onnx',
      bytes: 66762490,
      backends: ['webgpu', 'wasm'],
      credit: 'UVR-MDX-NET-Voc_FT (Ultimate Vocal Remover: Anjok07, aufr33, MIT) — mirror: aaatmy/uvr-mdx-net-onnx',
      page: HF + 'aaatmy/uvr-mdx-net-onnx',
    },
    {
      id: 'insthq4',
      kind: 'mdx',
      name: 'MDX-Net Inst HQ 4（2 パート）',
      note: '伴奏を重視',
      stems: ['vocals', 'instrumental'],
      primary: 'instrumental',
      nfft: 5120, dimF: 2560, compensate: 1.019,
      url: HF + 'aaatmy/uvr-mdx-net-onnx/resolve/main/UVR-MDX-NET-Inst_HQ_4.onnx',
      bytes: 59074342,
      backends: ['webgpu', 'wasm'],
      credit: 'UVR-MDX-NET-Inst_HQ_4 (Ultimate Vocal Remover: Anjok07, aufr33, MIT) — mirror: aaatmy/uvr-mdx-net-onnx',
      page: HF + 'aaatmy/uvr-mdx-net-onnx',
    },
  ];
})(self);
