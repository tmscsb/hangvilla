"""
How omr-models/text-finder.onnx and omr-models/text-letters.onnx were made: PaddleOCR's
models with their weights stored as 16-bit numbers and turned back into 32-bit ones when
the engine loads them. Half the download, the same speed, the same words read.

    uv venv --python 3.12 /tmp/q && uv pip install --python /tmp/q/bin/python onnx
    /tmp/q/bin/python omr-models/halve.py PATH/TO/PP-OCRv6_tiny_det_onnx/inference.onnx omr-models/text-finder.onnx
    /tmp/q/bin/python omr-models/halve.py PATH/TO/latin_PP-OCRv5_mobile_rec_onnx/inference.onnx omr-models/text-letters.onnx

The sources are https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx and
https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx (Apache-2.0). The input
is renamed to `picture`, the output to `found`.
"""
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

model = onnx.load(sys.argv[1])
graph = model.graph
used = {name for node in graph.node for name in node.input} | {output.name for output in graph.output}
names = {graph.input[0].name: "picture", graph.output[0].name: "found"}

# Some exporters keep the weights in Constant nodes instead: the same thing, elsewhere.
constants = [node for node in graph.node if node.op_type == "Constant" and node.attribute[0].name == "value"]
stored = list(graph.initializer)
for node in constants:
    weight = node.attribute[0].t
    weight.name = node.output[0]
    stored.append(weight)

weights, casts = [], []
for weight in stored:
    if weight.name not in used:
        continue
    values = numpy_helper.to_array(weight)
    if weight.data_type == TensorProto.FLOAT and values.size > 64 and np.abs(values).max() < 65000:
        weights.append(numpy_helper.from_array(values.astype(np.float16), weight.name + "_half"))
        casts.append(helper.make_node("Cast", [weight.name + "_half"], [weight.name], to=TensorProto.FLOAT))
    else:
        weights.append(weight)
nodes = casts + [node for node in graph.node if node not in constants]
for node in nodes:
    node.input[:] = [names.get(name, name) for name in node.input]
    node.output[:] = [names.get(name, name) for name in node.output]
    del node.metadata_props[:]
    node.doc_string = ""
graph.input[0].name, graph.output[0].name = "picture", "found"
for field, value in ((graph.initializer, weights), (graph.node, nodes)):
    del field[:]
    field.extend(value)
del graph.value_info[:]
model.ir_version = max(model.ir_version, 4)  # before that, weights had to be inputs as well
onnx.checker.check_model(model)
onnx.save(model, sys.argv[2])
