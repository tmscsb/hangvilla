/**
 * Reading one staff with homr's transformer ("TrOMR"): a picture of a single straightened
 * staff goes in, the symbols on it come out, left to right.
 *
 * The encoder looks at the picture once; the decoder then writes one symbol per step, each
 * step seeing the symbols before it (kept in the `cache_*` tensors, so a step costs the same
 * however long the staff is). A symbol has several parts decided together: what it is
 * (`rhythm`: note_4, rest_8, barline, clef_G2…), its pitch as written, its accidental
 * (`lift`), slur and beam, and which voice of the staff it belongs to (`position`).
 *
 * The same code runs in the browser (onnxruntime-web, in a worker) and on the command line
 * (onnxruntime-node): the caller hands over the runtime as `Ort`.
 */
import { LIFT_TOKENS, PITCH_TOKENS, POSITION_TOKENS, RHYTHM_TOKENS, SLUR_TOKENS } from './vocab';

export const STAFF_IMAGE_WIDTH = 1280;
export const STAFF_IMAGE_HEIGHT = 256;
const MAX_SYMBOLS = 608;
const EOS = 2;
const DECODER_LAYERS = 8;
const HEADS = 8;
const HEAD_SIZE = 64;
/** The picture is normalised with the mean and spread the model was trained with. */
const MEAN = 0.7931;
const SPREAD = 0.1738;

/** The slice of onnxruntime both runtimes share. */
export interface OrtTensor {
  readonly data: ArrayLike<number | bigint>;
  readonly dims: readonly number[];
  dispose?(): void;
}

export interface OrtSession {
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}

export interface Ort {
  Tensor: new (type: 'float32' | 'int64', data: Float32Array | BigInt64Array, dims: readonly number[]) => OrtTensor;
}

export interface StaffReader {
  ort: Ort;
  encoder: OrtSession;
  decoder: OrtSession;
}

export interface StaffSymbol {
  /** note_4, note_8., rest_2, barline, clef_G2, keySignature_-2, timeSignature/4, chord… */
  rhythm: string;
  /** As written (the key signature applies), e.g. B4; '.' when the symbol has none. */
  pitch: string;
  /** '#', 'b', 'N', '##', 'bb', or '_' / '.' for none. */
  lift: string;
  /** slurStart, slurStop, beamStart… joined with '_', or '_' / '.'. */
  slur: string;
  /** upper / upper2: first and second voice of the staff ('.' for symbols without one). */
  position: string;
  /** Where the reader was looking, in pixels of the staff picture (rough). */
  x: number;
  y: number;
}

/** Gray values 0…255 of a 1280×256 staff picture, as the model's input. */
export function staffPictureToInput(gray: Uint8Array | Uint8ClampedArray): Float32Array {
  const input = new Float32Array(STAFF_IMAGE_WIDTH * STAFF_IMAGE_HEIGHT);
  for (let i = 0; i < input.length; i++) input[i] = (gray[i] / 255 - MEAN) / SPREAD;
  return input;
}

function best(tensor: OrtTensor): number {
  // [1, 1, classes]: the last (only) position's scores.
  const data = tensor.data as ArrayLike<number>;
  const classes = tensor.dims[tensor.dims.length - 1];
  const from = data.length - classes;
  let index = 0;
  for (let i = 1; i < classes; i++) if (data[from + i] > data[from + index]) index = i;
  return index;
}

const visible = (name: string | undefined) => (name === undefined || name === 'PAD' || name === 'BOS' || name === 'EOS' ? '' : name);

/**
 * The symbols of one staff picture (see staffPictureToInput). `onSymbol` is called after
 * every symbol with how many have been read; returning false stops the reading there.
 */
export async function readStaffPicture(
  reader: StaffReader,
  input: Float32Array,
  onSymbol?: (count: number) => boolean | void,
): Promise<StaffSymbol[]> {
  const { ort, encoder, decoder } = reader;
  const picture = new ort.Tensor('float32', input, [1, 1, STAFF_IMAGE_HEIGHT, STAFF_IMAGE_WIDTH]);
  const context = (await encoder.run({ input: picture })).output;
  const width = context.dims[2];
  // After the first step the decoder has the picture in its cache: a one-row stand-in is enough.
  const contextStub = new ort.Tensor('float32', (context.data as Float32Array).slice(0, width), [1, 1, width]);
  const one = (value: number) => new ort.Tensor('int64', BigInt64Array.from([BigInt(value)]), [1, 1]);

  let cache: OrtTensor[] = Array.from({ length: DECODER_LAYERS * 4 }, () => new ort.Tensor('float32', new Float32Array(0), [1, HEADS, 0, HEAD_SIZE]));
  let previous = { rhythm: 1, pitch: 0, lift: 0, articulation: 0, slur: 0 };
  const symbols: StaffSymbol[] = [];

  for (let step = 0; step < MAX_SYMBOLS; step++) {
    const feeds: Record<string, OrtTensor> = {
      rhythms: one(previous.rhythm),
      pitchs: one(previous.pitch),
      lifts: one(previous.lift),
      articulations: one(previous.articulation),
      slurs: one(previous.slur),
      context: step === 0 ? context : contextStub,
      cache_len: new ort.Tensor('int64', BigInt64Array.from([BigInt(step)]), [1]),
    };
    cache.forEach((tensor, index) => { feeds[`cache_in${index}`] = tensor; });
    const out = await decoder.run(feeds);
    for (const tensor of cache) tensor.dispose?.();
    cache = cache.map((_, index) => out[`cache_out${index}`]);

    previous = {
      rhythm: best(out.out_rhythms),
      pitch: best(out.out_pitchs),
      lift: best(out.out_lifts),
      articulation: best(out.out_articulations),
      slur: best(out.out_slurs),
    };
    if (previous.rhythm === EOS) break;
    const where = out.attention.data as ArrayLike<number>;
    const rhythm = visible(RHYTHM_TOKENS[previous.rhythm]);
    if (rhythm) {
      symbols.push({
        rhythm,
        pitch: PITCH_TOKENS[previous.pitch] ?? '.',
        lift: LIFT_TOKENS[previous.lift] ?? '.',
        slur: SLUR_TOKENS[previous.slur] ?? '.',
        position: POSITION_TOKENS[best(out.out_positions)] ?? '.',
        x: Number(where[0]),
        y: Number(where[1]),
      });
    }
    if (onSymbol?.(symbols.length) === false) break;
  }
  for (const tensor of cache) tensor.dispose?.();
  return symbols;
}
