"""Compare exported one-to-one boxes on real validation pages, order-invariant."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

from experiment_data import write_json
from experiment_eval import Detector, iou_matrix


def check(run_dir, model_name="yolo26n"):
    import torch
    from ultralytics import YOLO
    torch.set_num_threads(4)
    run_dir = Path(run_dir).resolve()
    manifest = json.loads((run_dir / "dataset/manifest.json").read_text(encoding="utf-8"))
    detector = Detector(run_dir / f"artifacts/onepiece_bubble_{model_name}.onnx")
    model = YOLO(run_dir / f"artifacts/onepiece_bubble_{model_name}.pt").model.float().eval()
    model.end2end = True
    model.model[-1].export = True
    model.model[-1].format = "onnx"
    checks = []
    for page in manifest["splits"]["val"][:3]:
        image = cv2.imread(str(run_dir / "dataset" / page["image"]))
        height, width = image.shape[:2]
        scale = min(detector.size/width, detector.size/height)
        new_w, new_h = math.floor(width*scale+.5), math.floor(height*scale+.5)
        resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
        affine = np.asarray([[1,0,(detector.size-new_w)/2],[0,1,(detector.size-new_h)/2]], dtype=np.float32)
        canvas = cv2.warpAffine(resized, affine, (detector.size,detector.size), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(128,128,128))
        tensor = np.ascontiguousarray(canvas[:,:,::-1].transpose(2,0,1)[None], dtype=np.float32)/255
        with torch.inference_mode():
            native = model(torch.from_numpy(tensor))
        if isinstance(native, (tuple, list)):
            native = native[0]
        native = native.numpy()[0]
        exported = detector.session.run(None, {detector.name: tensor})[0][0]
        native, exported = native[native[:,4] >= .05], exported[exported[:,4] >= .05]
        if len(native) != len(exported):
            raise RuntimeError("ONNX/native confident detection count mismatch")
        row, column = linear_sum_assignment(1-iou_matrix(native[:,:4], exported[:,:4]))
        coordinates = float(np.max(np.abs(native[row,:4]-exported[column,:4]), initial=0))
        confidence = float(np.max(np.abs(native[row,4]-exported[column,4]), initial=0))
        if coordinates > .02 or confidence > .0001:
            raise RuntimeError(f"ONNX/native parity failed: {coordinates}px, {confidence} score")
        checks.append({"page_id": page["page_id"], "detections_at_confidence_005": len(native), "max_coordinate_error_pixels": coordinates, "max_score_error": confidence})
    result = {"protocol": "Same FP32 input, native PyTorch vs CPU ONNX; 3 real validation pages; score >=0.05; order-invariant Hungarian IoU pairing; tolerance .02px and .0001 score", "passed": True, "checks": checks}
    write_json(run_dir / "export_parity.json", result)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--model-name", default="yolo26n")
    args = parser.parse_args()
    check(args.run_dir, args.model_name)
