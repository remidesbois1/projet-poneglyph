"""Fine-tune on prepare_v3 crops. Test scoring is a separate, post-selection step."""
import argparse
import hashlib
import json
import time
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import timm
import torch
import torch.nn.functional as F
from torch import nn

from train import CLASS_NAMES, NORMALIZE_MEAN, NORMALIZE_STD, atomic_json, classification_metrics, set_seed

V4 = 'mobilenetv4_conv_small.e2400_r224_in1k'
V3 = 'mobilenetv3_large_100.ra_in1k'
SMALL = 'mobilenetv3_small_100.lamb_in1k'
RUNS = {'v4': (V4, 4), 'v4-title': (V4, 5), 'v3-large': (V3, 4), 'control-small': (SMALL, 4)}
WEIGHTS = {V4: '7a7102ec18f62bbfb555b6fe829bbb5af749516b84174926c29ffdfdfc03aec4',
           SMALL: '46d2c063b18125884c48937afa4c49e18128869e52e8db96df48bf0a4d7ff697',
           V3: 'f425af34cc1cead2b5d6211f789a1f30b94835dc32f9c0fcc5a916e4fd2dde85'}


def progress(root, text):
    print(text, flush=True)
    with (root / 'PROGRESS.md').open('a', encoding='utf-8') as file:
        file.write(f'\n- {text}\n')


def merge_titles(x):
    # log(exp(book) + exp(title)), stable and using only basic ONNX operators.
    a, b = x[:, :1], x[:, 4:5]
    peak = torch.maximum(a, b)
    cover = peak + torch.log(torch.exp(a - peak) + torch.exp(b - peak))
    return torch.cat((cover, x[:, 1:4]), 1)


class WorkerModel(nn.Module):
    def __init__(self, backbone, classes):
        super().__init__()
        self.backbone = backbone
        self.classes = classes

    def forward(self, x):
        logits = self.backbone(x)
        return merge_titles(logits) if self.classes == 5 else logits


def metrics(rows, logits):
    y = np.array([CLASS_NAMES.index(r['label']) for r in rows])
    prob = logits.double().softmax(1).cpu().numpy()
    result = classification_metrics(y, prob.argmax(1))
    drop = prob[:, 2] > .90
    wrong = drop & (y != 2)
    summary = prob[:, 3] >= .80
    chosen = {}
    for i in np.flatnonzero(summary):
        v = rows[i]['volume']
        if v not in chosen or prob[i, 3] > prob[chosen[v], 3]:
            chosen[v] = i
    result.update(
        wrong_drops=int(wrong.sum()), wrong_drop_rate=float(wrong.sum() / (y != 2).sum()),
        wrong_by_class={name: int((drop & (y == i)).sum()) for i, name in enumerate(CLASS_NAMES) if i != 2},
        annexe_removed=int((drop & (y == 2)).sum()), removal_recall=float(drop[y == 2].mean()),
        missed_annexes=int((~drop & (y == 2)).sum()),
        summary_selected=len(chosen), summary_correct=sum(int(y[i] == 3) for i in chosen.values()),
        false_summary_candidates=int((summary & (y != 3)).sum()),
        wrong_pages=[dict(rows[i], p_annexe=float(prob[i, 2])) for i in np.flatnonzero(wrong)])
    return result


def inputs(images, mean, std, augment=False):
    x = images.permute(0, 3, 1, 2)
    if augment:
        n = len(x)
        angle, zoom, dx, dy, contrast, light = torch.rand(6, n, device=x.device) * 2 - 1
        angle = angle * .035
        scale = .875 + zoom * .045
        c, s = angle.cos() * scale, angle.sin() * scale
        theta = torch.stack([c, -s, dx * .06, s, c, dy * .06], 1).view(n, 2, 3)
        grid = F.affine_grid(theta, (n, 3, 224, 224), align_corners=False)
        x = F.grid_sample(x.float(), grid, align_corners=False)
        x = ((x - 128) * (1 + contrast[:, None, None, None] * .18) + 128 + light[:, None, None, None] * 12).clamp_(0, 255)
    else:
        x = x[:, :, 16:240, 16:240].float()
    return x.div_(255).sub_(mean).div_(std).contiguous(memory_format=torch.channels_last)


def export(model, example, out, config):
    path = out / 'page_type_classifier.onnx'
    model.cpu().eval()
    torch.onnx.export(model, example, path, input_names=['input'], output_names=['logits'],
                      opset_version=17, dynamo=False)
    graph = onnx.load(path)
    onnx.checker.check_model(graph)
    session = ort.InferenceSession(str(path), providers=['CPUExecutionProvider'])
    actual = session.run(['logits'], {'input': example.numpy()})[0]
    np.testing.assert_allclose(actual, model(example).detach().numpy(), atol=1e-4, rtol=1e-4)
    atomic_json(out / 'page_type_classifier.metadata.json', {
        'format': 'page_type_classifier_v1', 'architecture': config['architecture'], 'classes': CLASS_NAMES,
        'input': {'name': 'input', 'shape': [1, 3, 224, 224], 'color_space': 'RGB'},
        'output': {'name': 'logits', 'shape': [1, 4]},
        'preprocessing': {'resize_shortest_edge': 256, 'center_crop': 224, 'mean': NORMALIZE_MEAN, 'std': NORMALIZE_STD},
        'opset': 17, 'operators': sorted({node.op_type for node in graph.graph.node}),
        'sha256': hashlib.sha256(path.read_bytes()).hexdigest()})


def fit(args, name, data, groups, mean, std):
    arch, classes = RUNS[name]
    out = args.root / 'runs' / name
    out.mkdir(parents=True, exist_ok=False)
    set_seed(args.seed)
    torch.backends.cudnn.benchmark = False
    weights = args.root / 'weights' / (arch + '.safetensors')
    if hashlib.sha256(weights.read_bytes()).hexdigest() != WEIGHTS[arch]:
        raise ValueError(f'Unexpected ImageNet weights: {weights}')
    model = timm.create_model(arch, pretrained=True, num_classes=classes,
                              pretrained_cfg_overlay={'file': str(weights)}).to('cuda', memory_format=torch.channels_last)
    worker = WorkerModel(model, classes)
    train, val = groups['train'], groups['validation']
    ids = torch.tensor([r['index'] for r in train], device='cuda')
    valid = torch.tensor([r['index'] for r in val], device='cuda')
    y = torch.tensor([4 if classes == 5 and r['label'] == 'cover' and r['sub'] in ('chapter_title', 'title_spread')
                      else CLASS_NAMES.index(r['label']) for r in train], device='cuda')
    weight = torch.bincount(y).float().pow(-.45)
    head = list(model.get_classifier().parameters())
    body = [p for p in model.parameters() if all(p is not h for h in head)]
    opt = torch.optim.AdamW([{'params': body, 'lr': .0004}, {'params': head, 'lr': .002}], weight_decay=.01, fused=True)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.epochs, eta_min=1e-5)
    config = dict(architecture=arch, classes=classes, seed=args.seed, batch=args.batch, epochs=args.epochs,
                  counts=torch.bincount(y).tolist(), weights_sha256=WEIGHTS[arch], torch=str(torch.__version__), timm=timm.__version__)
    history, best = [], (-1, -1, -1)
    progress(args.root, f'{name} : lancement {arch}, {classes} classes internes, {args.epochs} époques.')
    for epoch in range(1, args.epochs + 1):
        start = time.perf_counter()
        model.train()
        total = torch.zeros((), device='cuda')
        for idx in torch.randperm(len(ids), device='cuda').split(args.batch):
            x = inputs(data[ids[idx]], mean, std, True)
            opt.zero_grad(set_to_none=True)
            with torch.autocast('cuda', dtype=torch.bfloat16):
                loss = F.cross_entropy(model(x), y[idx], weight=weight)
            loss.backward()
            opt.step()
            total += loss.detach() * len(idx)
        worker.eval()
        with torch.no_grad():
            logits = torch.cat([worker(inputs(data[i], mean, std)) for i in valid.split(args.batch)])
        report = metrics(val, logits)
        entry = dict(epoch=epoch, loss=total.item() / len(ids), lr=schedule.get_last_lr(), validation=report,
                     seconds=time.perf_counter() - start)
        schedule.step()
        history.append(entry)
        atomic_json(out / 'history.json', history)
        score = (report['macro_f1'], -report['wrong_drops'], report['cover_f1'])
        if score > best:
            best, selected = score, entry
            torch.save(dict(config=config, epoch=epoch, state_dict=model.state_dict()), out / 'best.pt')
        progress(args.root, f"{name} {epoch}/{args.epochs} : loss {entry['loss']:.4f}, validation macro-F1 {score[0]:.4f}, "
                 f"retraits erronés {report['wrong_drops']}, rappel retrait {report['removal_recall']:.3f} ({entry['seconds']:.1f} s).")
    model.load_state_dict(torch.load(out / 'best.pt', map_location='cpu', weights_only=True)['state_dict'])
    export(worker, inputs(data[valid[:1]], mean, std).cpu(), out, config)
    atomic_json(out / 'metrics.json', dict(config=config, selected=selected))
    progress(args.root, f"{name} : export FP32 vérifié, époque {selected['epoch']}, validation macro-F1 {best[0]:.4f}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--runs', nargs='+', choices=RUNS, default=list(RUNS))
    parser.add_argument('--epochs', type=int, default=10)
    parser.add_argument('--batch', type=int, default=256)
    parser.add_argument('--seed', type=int, default=42)
    args = parser.parse_args()
    groups = json.loads((args.root / 'pages.json').read_text(encoding='utf-8'))
    data = torch.from_numpy(np.load(args.root / 'crops.npy', mmap_mode='c')).cuda()
    mean, std = [torch.tensor(v, device='cuda').view(1, 3, 1, 1) for v in (NORMALIZE_MEAN, NORMALIZE_STD)]
    for name in args.runs:
        fit(args, name, data, groups, mean, std)


if __name__ == '__main__':
    main()
