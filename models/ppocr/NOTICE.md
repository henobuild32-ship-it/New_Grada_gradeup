# PaddleOCR PP-OCRv5 mobile

The following model weights are redistributed unmodified under the Apache License 2.0 (LICENSE.txt). Credit to the PaddlePaddle authors.

* [det.onnx](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/tree/e6f4fa85f00e168c862bc462aebca69eef9b3d3d) is inference.onnx from the text detection model.
* [latin.onnx](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/tree/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f) is inference.onnx from the Latin recognition model.
* latin.json is the ordered PostProcess.character_dict extracted from inference.yml of that same Latin revision and serialized as JSON. Blank and space are added at runtime.

GradeUp runs inference on its server. No provider token, per-page OCR API, or model download at request time is required. Hosting, processing and private document storage still use infrastructure resources.
