"""Score the exact FP32 files with static batch 1, not the training checkpoints."""
import argparse
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

from train import CLASS_NAMES, NORMALIZE_MEAN, NORMALIZE_STD, atomic_json
from train_v3 import RUNS, metrics, progress


def score(root, name, data, rows):
    out = root / 'baseline' if name == 'baseline' else root / 'runs' / name
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(out / 'page_type_classifier.onnx'), options, providers=['CPUExecutionProvider'])
    inp, = session.get_inputs()
    output, = session.get_outputs()
    assert (inp.name, inp.shape, inp.type) == ('input', [1, 3, 224, 224], 'tensor(float)')
    assert (output.name, output.shape, output.type) == ('logits', [1, 4], 'tensor(float)')
    logits = np.empty((len(rows), 4), dtype=np.float32)
    x = np.empty((1, 3, 224, 224), dtype=np.float32)
    mean, std = [np.asarray(v, dtype=np.float32)[:, None, None] for v in (NORMALIZE_MEAN, NORMALIZE_STD)]
    for i, row in enumerate(rows):
        x[0] = data[row['index'], 16:240, 16:240].transpose(2, 0, 1)
        x /= 255
        x -= mean
        x /= std
        logits[i] = session.run(['logits'], {'input': x})[0][0]
    if not np.isfinite(logits).all():
        raise ValueError(f'Non-finite logits: {name}')
    np.save(out / 'test_logits.npy', logits)
    tensor = torch.from_numpy(logits)
    report = metrics(rows, tensor)
    for group, op in [('glenat', True), ('other', False)]:
        ids = [i for i, r in enumerate(rows) if r['volume'].startswith('one-piece-t') == op]
        report[group] = metrics([rows[i] for i in ids], tensor[ids])
    annexe = np.array([row['label'] == CLASS_NAMES[2] for row in rows])
    p = tensor.double().softmax(1).numpy()[:, 2]
    report['thresholds'] = {str(t): {'wrong': int((p[~annexe] > t).sum()), 'removed': int((p[annexe] > t).sum())}
                            for t in (.9, .95, .99, .999)}
    path = out / 'metrics.json'
    run = {} if name == 'baseline' else json.loads(path.read_text(encoding='utf-8'))
    atomic_json(path, dict(run, test=report))
    progress(root, f"Test ONNX {name} : macro-F1 {report['macro_f1']:.4f}, {report['wrong_drops']} faux retraits, "
             f"{report['annexe_removed']} annexes retirées, {report['summary_correct']} sommaires choisis correctement.")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--runs', nargs='+', choices=['baseline', *RUNS], default=['baseline', *RUNS])
    args = parser.parse_args()
    pages = json.loads((args.root / 'pages.json').read_text(encoding='utf-8'))['test']
    crops = np.load(args.root / 'crops.npy', mmap_mode='r')
    for run in args.runs:
        score(args.root, run, crops, pages)
