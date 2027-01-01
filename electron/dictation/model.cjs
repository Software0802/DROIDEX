const BASE =
  'https://huggingface.co/csukuangfj2/sherpa-onnx-x-asr-zipformer-transducer-zh-en-int8-2026-06-03/resolve/bbc3ebbf8f134848f804967f3a3b69f981308a85/';
const files = [
  [
    'encoder-epoch-99-avg-1.int8.onnx',
    161744450,
    '2964d4afd257762931184b15fac04bcae79158b6b84fd9441fc33c8eb5a360ab',
  ],
  [
    'decoder-epoch-99-avg-1.onnx',
    11309084,
    'c6a045cd52d4d2693c19218f404be6e37b6130e1244814ce31fa2188e4355cb5',
  ],
  [
    'joiner-epoch-99-avg-1.int8.onnx',
    2581422,
    '82e88dad29301e29144565cd3b7347fa163f07ddb30ea60346b7c4c536adf4ba',
  ],
  ['tokens.txt', 59240, 'ad0df596d9cc60c90795409549ccf7d1c4f901bdc060dd6b2b067d9ef2fddfaf'],
].map(([name, bytes, sha256]) => ({ name, bytes, sha256, url: BASE + name }));
module.exports = { files };
