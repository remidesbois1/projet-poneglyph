# -*- coding: utf-8 -*-
from __future__ import annotations
import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT_DIR / 'docker_scripts'))
from common_training.splits import SPLITS, load_manifest, tome_split  # noqa: E402


def export_dataset(
    annotations_file: Path,
    output_dir: Path,
    base_image_dir: Path,
    only_validated: bool = False,
) -> dict[str, Any]:
    if not annotations_file.exists():
        raise FileNotFoundError(f'Fichier annotations introuvable: {annotations_file}')
    with annotations_file.open('r', encoding='utf-8') as f:
        data = json.load(f)
    annotations_dict = data.get('annotations', {})
    if not annotations_dict:
        raise ValueError('Aucune annotation trouvée dans le fichier JSON.')

    for kind in ('images', 'labels'):
        for split in SPLITS:
            (output_dir / kind / split).mkdir(parents=True, exist_ok=True)

    counts = dict.fromkeys(SPLITS, 0)
    total_lines = 0
    manifest = load_manifest()
    empty_samples = 0

    for bubble_id, entry in annotations_dict.items():
        status = entry.get('status', 'unannotated')
        if only_validated and status != 'validated':
            continue
        if status == 'unannotated' and not entry.get('lines'):
            continue

        rel_img = entry.get('image_file') or entry.get('image_path')
        if not rel_img:
            continue
        src_img_path = base_image_dir / rel_img
        if not src_img_path.exists():
            src_img_path = base_image_dir / Path(rel_img).name
            if not src_img_path.exists():
                continue

        img_w = float(entry.get('width') or 0)
        img_h = float(entry.get('height') or 0)
        if img_w <= 0 or img_h <= 0:
            from PIL import Image
            with Image.open(src_img_path) as im:
                img_w, img_h = float(im.width), float(im.height)

        split = entry.get('split')
        if split not in SPLITS:
            # Without a recorded split, bubbles of the same page stay together.
            split = tome_split(f"page:{entry.get('page_id') or bubble_id}", manifest)
        out_img_name = f'bubble_{bubble_id}_{src_img_path.name}'
        out_lbl_name = f'bubble_{bubble_id}_{src_img_path.stem}.txt'
        dst_img_path = output_dir / 'images' / split / out_img_name
        dst_lbl_path = output_dir / 'labels' / split / out_lbl_name

        shutil.copy2(src_img_path, dst_img_path)

        lines = entry.get('lines', [])
        label_lines: list[str] = []
        for line in lines:
            x1 = float(line.get('x1', 0))
            y1 = float(line.get('y1', 0))
            x2 = float(line.get('x2', 0))
            y2 = float(line.get('y2', 0))
            min_x, max_x = min(x1, x2), max(x1, x2)
            min_y, max_y = min(y1, y2), max(y1, y2)
            min_x = max(0.0, min(min_x, img_w))
            max_x = max(0.0, min(max_x, img_w))
            min_y = max(0.0, min(min_y, img_h))
            max_y = max(0.0, min(max_y, img_h))
            box_w = max_x - min_x
            box_h = max_y - min_y
            if box_w < 2 or box_h < 2:
                continue
            x_center = (min_x + max_x) / (2.0 * img_w)
            y_center = (min_y + max_y) / (2.0 * img_h)
            norm_w = box_w / img_w
            norm_h = box_h / img_h
            label_lines.append(f'0 {x_center:.6f} {y_center:.6f} {norm_w:.6f} {norm_h:.6f}')
            total_lines += 1

        if not label_lines:
            empty_samples += 1
        body = '\n'.join(label_lines) + ('\n' if label_lines else '')
        dst_lbl_path.write_text(body, encoding='utf-8')
        counts[split] += 1

    data_yaml_path = output_dir / 'data.yaml'
    norm_path = output_dir.resolve().as_posix()
    yaml_body = f'path: {norm_path}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: line\n'
    data_yaml_path.write_text(yaml_body, encoding='utf-8')

    summary = {
        **{f'{split}_samples': count for split, count in counts.items()},
        'total_samples': sum(counts.values()),
        'total_lines': total_lines,
        'empty_samples': empty_samples,
        'output_dir': str(output_dir),
        'data_yaml': str(data_yaml_path),
    }
    return summary

def main():
    parser = argparse.ArgumentParser(description='Exporte les annotations vers un dataset YOLO.')
    parser.add_argument('--annotations', type=Path, default=Path(__file__).resolve().parent / 'bubble_line_annotations.json')
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'bubble_line_dataset' / 'dataset')
    parser.add_argument('--images', type=Path, default=ROOT_DIR / 'docker_scripts' / 'finetune_falcon_ocr' / 'dataset')
    parser.add_argument('--only-validated', action='store_true')
    args = parser.parse_args()
    summary = export_dataset(
        annotations_file=args.annotations,
        output_dir=args.output,
        base_image_dir=args.images,
        only_validated=args.only_validated,
    )
    print(f'Export terminé: {summary["train_samples"]} train, {summary["val_samples"]} val, {summary["test_samples"]} test, {summary["total_lines"]} lignes')

if __name__ == '__main__':
    main()
