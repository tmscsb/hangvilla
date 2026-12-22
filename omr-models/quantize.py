"""
How omr-models/encoder-q8.onnx was made: homr's staff encoder with the weights of its
matrix products stored as 8-bit numbers (53 MB -> 17 MB), read as accurately on Hangvilla's
test pages. The decoder homr ships is already stored this way.

    uv venv --python 3.12 /tmp/q && uv pip install --python /tmp/q/bin/python onnx onnxruntime
    /tmp/q/bin/python omr-models/quantize.py PATH/TO/encoder_pytorch_model_617-….onnx omr-models/encoder-q8.onnx

The source file is in homr's release "onnx_checkpoints"
(https://github.com/liebharc/homr/releases), or inside an installed homr:
site-packages/homr/transformer/.
"""
import sys

from onnxruntime.quantization import QuantType, quantize_dynamic

quantize_dynamic(sys.argv[1], sys.argv[2], weight_type=QuantType.QUInt8, op_types_to_quantize=["MatMul", "Gemm"])
