import { PreTrainedTokenizer } from '@huggingface/transformers';
import { prepareImage, rotaryPositions } from '../../../../frontend/src/lib/falconPreprocessing.js';

/** Falcon OCR on ONNX Runtime CPU: same weights and image preparation as the browser engine, greedy decoding. */
export async function loadFalcon(ort, files, options) {
  const { manifest } = files;
  const { config, max_new_tokens: maxTokens, stop_ids: stopIds } = manifest;
  const tokenizer = new PreTrainedTokenizer(files.tokenizer, files.tokenizerConfig);
  const session = await ort.InferenceSession.create(files.decoder, options);

  return async function read(canvas) {
    const image = await prepareImage(manifest, canvas);
    if (image.ids.length + maxTokens > config.max_seq_len) throw new Error('This area is too large for Falcon.');
    let cache = new ort.Tensor('float16', new Uint16Array(0), [config.n_layers, 2, 1, config.n_heads, 0, config.head_dim]);
    let length = 0;
    const generated = [];
    for (let step = 0; step < maxTokens; step += 1) {
      const isPrompt = step === 0;
      const count = isPrompt ? image.ids.length : 1;
      const rotary = isPrompt ? image : rotaryPositions(manifest, [image.lastPosition + step]);
      const output = await session.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from(isPrompt ? image.ids : [generated.at(-1)], BigInt), [1, count]),
        pixel_values: new ort.Tensor('float16', isPrompt ? image.pixels : new Uint16Array(768), [1, count, 768]),
        pixel_mask: new ort.Tensor('bool', isPrompt ? image.mask : new Uint8Array(1), [1, count, 1]),
        rope_cos: new ort.Tensor('float32', rotary.cos, [1, count, 16, 32]),
        rope_sin: new ort.Tensor('float32', rotary.sin, [1, count, 16, 32]),
        attention_mask: new ort.Tensor('float16', isPrompt ? image.attention : new Uint16Array(length + 1), [1, 1, count, length + count]),
        sink_template: new ort.Tensor('float16', new Uint16Array(16 * count), [1, 16, count, 1]),
        past_key_values: cache,
      }, ['next_token', 'present_key_values']);
      cache = output.present_key_values;
      length += count;
      const token = Number(output.next_token.data[0]);
      if (stopIds.includes(token)) break;
      generated.push(token);
    }
    return tokenizer.decode(generated, { skip_special_tokens: false, clean_up_tokenization_spaces: false }).trim();
  };
}
