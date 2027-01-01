const path = require('node:path');
const { OfflineRecognizer } = require('sherpa-onnx-node');
const { Converter } = require('opencc-js/t2cn');

const directory = process.argv[2];
const convert = Converter({ from: 't', to: 'cn' });
let recognizer;
function getRecognizer() {
  recognizer ??= new OfflineRecognizer({
    modelConfig: {
      transducer: {
        encoder: path.join(directory, 'encoder-epoch-99-avg-1.int8.onnx'),
        decoder: path.join(directory, 'decoder-epoch-99-avg-1.onnx'),
        joiner: path.join(directory, 'joiner-epoch-99-avg-1.int8.onnx'),
      },
      tokens: path.join(directory, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
    },
  });
  return recognizer;
}

process.parentPort.on('message', ({ data }) => {
  if (data?.type !== 'transcribe') return;
  try {
    const model = getRecognizer();
    const stream = model.createStream();
    stream.acceptWaveform({ samples: data.samples, sampleRate: data.sampleRate });
    model.decode(stream);
    const result = model.getResult(stream);
    process.parentPort.postMessage({
      type: 'result',
      id: data.id,
      result: {
        text: convert(result.text).trim(),
        tokens: result.tokens.map(convert),
        timestamps: result.timestamps,
      },
    });
  } catch (error) {
    process.parentPort.postMessage({ type: 'result', id: data.id, error: error.message });
  }
});
