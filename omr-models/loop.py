"""
How omr-models/decoder-loop.onnx was made: homr's decoder, arranged to write a whole staff
in one call instead of one symbol per call. It holds no weights of its own: they stay in
decoder.onnx, which this file points into (byte positions), so both files belong together.

    uv venv --python 3.12 /tmp/q && uv pip install --python /tmp/q/bin/python onnx
    /tmp/q/bin/python omr-models/loop.py omr-models/decoder.onnx omr-models/decoder-loop.onnx

Called once per symbol, the decoder is handed its memory of the picture (42 MB) and hands it
back every time; copying that took longer than the reading itself. Here:

- the memory of the picture (keys and values of the cross attention) is worked out once,
  before the loop, and only looked at from inside it;
- a Loop node writes the symbols: each round takes the best token of every kind, feeds them
  to the next round, and stops after EOS or MAX_SYMBOLS.

In: context [1, positions, 512], the encoder's output. Out: symbols [n, 1, 6] (rhythm, pitch,
lift, articulation, slur, position; the last row is EOS unless the staff was too long) and
attention [n, 2] (x, y in the staff picture).
"""
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

MAX_SYMBOLS = 608
BOS, EOS = 1, 2
CACHES = 32  # 8 layers, each: self attention key, value; cross attention key, value
HEADS, HEAD_SIZE = 8, 64
TOKENS_IN = ["rhythms", "pitchs", "lifts", "articulations", "slurs"]
TOKENS_OUT = [f"out_{name}" for name in TOKENS_IN]
WEIGHTS_FILE = "decoder.onnx"

source, target = sys.argv[1:3]
model = onnx.load(source)
graph = model.graph
made_by = {output: node for node in graph.node for output in node.output}
cross_caches = {f"cache_in{i}" for i in range(CACHES) if i % 4 >= 2}
self_caches = [i for i in range(CACHES) if i % 4 < 2]


def is_cross(node):
    return node.op_type == "MultiHeadAttention" and node.input[6] in cross_caches


# Everything the cross attention's keys and values are made from: done once, before the loop.
once = set()


def collect(name):
    node = made_by.get(name)
    if node is None or node.output[0] in once:
        return
    for needed in node.input:
        collect(needed)
    once.add(node.output[0])


for node in graph.node:
    if is_cross(node):
        collect(node.input[1])
        collect(node.input[2])

before, step, renamed = [], [helper.make_node("Reshape", ["round", "hv_one"], ["cache_len"])], {}
for node in graph.node:
    if node.output[0] in once:
        before.append(node)
    elif is_cross(node):
        memory = []
        for which in (1, 2):
            name = f"hv_{node.output[which]}"
            before.append(helper.make_node("Reshape", [node.input[which], "hv_heads"], [f"{name}_split"]))
            before.append(helper.make_node("Transpose", [f"{name}_split"], [name], perm=[0, 2, 1, 3]))
            renamed[node.output[which]] = name
            memory.append(name)
        looking = onnx.NodeProto()
        looking.CopyFrom(node)
        del looking.input[:]
        looking.input.extend([node.input[0], *memory])
        del looking.output[1:]
        step.append(looking)
    else:
        step.append(node)
for node in step:
    for index, name in enumerate(node.input):
        node.input[index] = renamed.get(name, name)
assert not any("context" in node.input for node in step), "the loop still needs the encoder's output"

chosen = [f"best_{name}" for name in [*TOKENS_OUT, "out_positions"]]
for name in [*TOKENS_OUT, "out_positions"]:
    step.append(helper.make_node("ArgMax", [name], [f"best_{name}"], axis=2, keepdims=0))
step += [
    helper.make_node("Concat", chosen, ["symbol"], axis=1),
    helper.make_node("Reshape", ["best_out_rhythms", "hv_scalar"], ["rhythm"]),
    helper.make_node("Equal", ["rhythm", "hv_eos"], ["ended"]),
    helper.make_node("Not", ["ended"], ["go_on"]),
    helper.make_node("Identity", ["attention"], ["where"]),
]


def value(name, kind, shape):
    return helper.make_tensor_value_info(name, kind, shape)


INT, FLOAT, BOOL = TensorProto.INT64, TensorProto.FLOAT, TensorProto.BOOL
cache_shape = [1, HEADS, None, HEAD_SIZE]
body = helper.make_graph(
    step, "one_symbol",
    [value("round", INT, []), value("going", BOOL, []), *[value(name, INT, [1, 1]) for name in TOKENS_IN],
     *[value(f"cache_in{i}", FLOAT, cache_shape) for i in self_caches]],
    [value("go_on", BOOL, []), *[value(f"best_{name}", INT, [1, 1]) for name in TOKENS_OUT],
     *[value(f"cache_out{i}", FLOAT, cache_shape) for i in self_caches], value("symbol", INT, [1, 6]), value("where", FLOAT, [2])],
)
constants = {
    "hv_one": np.array([1], np.int64),
    "hv_scalar": np.array([], np.int64),
    "hv_heads": np.array([1, -1, HEADS, HEAD_SIZE], np.int64),
    "hv_rounds": np.array(MAX_SYMBOLS, np.int64),
    "hv_start": np.array(True),
    "hv_eos": np.array(EOS, np.int64),
    "hv_bos": np.array([[BOS]], np.int64),
    "hv_none": np.array([[0]], np.int64),
    "hv_empty": np.zeros((1, HEADS, 0, HEAD_SIZE), np.float32),
}
loop = helper.make_node(
    "Loop",
    ["hv_rounds", "hv_start", "hv_bos", *["hv_none"] * 4, *["hv_empty"] * len(self_caches)],
    [*[f"last_{i}" for i in range(len(TOKENS_IN) + len(self_caches))], "symbols", "attention"],
    name="write_symbols", body=body,
)

# The weights stay where they are: point at their bytes inside decoder.onnx.
with open(source, "rb") as file:
    content = file.read()
weights = []
for tensor in graph.initializer:
    if len(tensor.raw_data) >= 1024:
        offset = content.find(tensor.raw_data)
        assert offset > 0, tensor.name
        length = len(tensor.raw_data)
        tensor.ClearField("raw_data")
        tensor.data_location = TensorProto.EXTERNAL
        for key, entry in (("location", WEIGHTS_FILE), ("offset", offset), ("length", length)):
            tensor.external_data.add(key=key, value=str(entry))
    weights.append(tensor)

result = helper.make_model(
    helper.make_graph(
        [*before, loop], "staff",
        [value("context", FLOAT, [1, None, 512])], [value("symbols", INT, [None, 1, 6]), value("attention", FLOAT, [None, 2])],
        initializer=[*weights, *[numpy_helper.from_array(array, name) for name, array in constants.items()]],
    ),
    opset_imports=model.opset_import, ir_version=model.ir_version,
)
with open(target, "wb") as file:
    file.write(result.SerializeToString())
