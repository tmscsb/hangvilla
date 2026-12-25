/**
 * Reading one staff with homr's transformer ("TrOMR"): a picture of a single straightened
 * staff goes in, the symbols on it come out, left to right.
 *
 * The encoder looks at the picture once; the decoder then writes the symbols one after the
 * other, each seeing the ones before it. All of a staff's symbols come from one call: the
 * loop is inside the model (omr-models/loop.py), which saves handing the decoder its 42 MB
 * memory of the picture for every symbol. A symbol has several parts decided together: what it is
 * (`rhythm`: note_4, rest_8, barline, clef_G2…), its pitch as written, its accidental
 * (`lift`), slur and beam, and which voice of the staff it belongs to (`position`).
 *
 * The same code runs in the browser (onnxruntime-web, in a worker) and on the command line
 * (onnxruntime-node): the caller hands over the runtime as `Ort`.
 */
import { LIFT_TOKENS, PITCH_TOKENS, POSITION_TOKENS, RHYTHM_TOKENS, SLUR_TOKENS } from './vocab';

export const STAFF_IMAGE_WIDTH = 1280;
export const STAFF_IMAGE_HEIGHT = 256;
const EOS = 2;
/** Numbers per symbol in the decoder's output: rhythm, pitch, lift, articulation, slur, position. */
const PARTS = 6;
/** The picture is normalised with the mean and spread the model was trained with. */
const MEAN = 0.7931;
const SPREAD = 0.1738;

/** The slice of onnxruntime both runtimes share. */
export interface OrtTensor {
  readonly data: ArrayLike<number | bigint>;
  readonly dims: readonly number[];
}

export interface OrtSession {
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}

export interface Ort {
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => OrtTensor;
}

export interface StaffReader {
  ort: Ort;
  /** `input` (the staff picture) → `output`. */
  encoder: OrtSession;
  /** `context` (the encoder's output) → `symbols`, `attention` (omr-models/decoder-loop.onnx). */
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

const visible = (name: string | undefined) => (name === undefined || name === 'PAD' || name === 'BOS' || name === 'EOS' ? '' : name);

/**
 * The symbols of one staff picture (see staffPictureToInput). `onLooked` is called when the
 * encoder is done, about halfway; returning false stops the reading there.
 */
export async function readStaffPicture(
  { ort, encoder, decoder }: StaffReader,
  input: Float32Array,
  onLooked?: () => boolean | void,
): Promise<StaffSymbol[]> {
  const picture = new ort.Tensor('float32', input, [1, 1, STAFF_IMAGE_HEIGHT, STAFF_IMAGE_WIDTH]);
  const context = (await encoder.run({ input: picture })).output;
  if (onLooked?.() === false) return [];
  const { symbols: rows, attention } = await decoder.run({ context });

  const symbols: StaffSymbol[] = [];
  for (let row = 0; row < rows.dims[0]; row++) {
    const [rhythmToken, pitch, lift, , slur, position] = Array.from({ length: PARTS }, (_, part) => Number(rows.data[row * PARTS + part]));
    if (rhythmToken === EOS) break;
    const rhythm = visible(RHYTHM_TOKENS[rhythmToken]);
    if (!rhythm) continue;
    symbols.push({
      rhythm,
      pitch: PITCH_TOKENS[pitch] ?? '.',
      lift: LIFT_TOKENS[lift] ?? '.',
      slur: SLUR_TOKENS[slur] ?? '.',
      position: POSITION_TOKENS[position] ?? '.',
      x: Number(attention.data[row * 2]),
      y: Number(attention.data[row * 2 + 1]),
    });
  }
  return symbols;
}
