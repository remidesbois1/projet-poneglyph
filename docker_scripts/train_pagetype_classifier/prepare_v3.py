"""Build the immutable v2 snapshot's center crops outside the source dataset."""
import argparse
import hashlib
import json
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

TEST = {f'one-piece-t{i:02}' for i in (7, 12, 19, 27, 35, 44, 53, 61, 72, 81, 93, 100)} | {
    'berserk-t20', 'bleach-t40', 'naruto-t30'}
VALID = {f'one-piece-t{i:02}' for i in (10, 23, 38, 55, 66, 78, 96)} | {'hxh-t20'}


def crop(path):
    with Image.open(path) as im:
        scale = 256 / min(im.size)
        size = tuple(int(d * scale + .5) for d in im.size)
        left, top = ((d - 256) // 2 for d in size)
        resized = im.convert('RGB').resize(size, Image.Resampling.BILINEAR)
        return np.asarray(resized.crop((left, top, left + 256, top + 256)))


def prepare(source, out):
    out.mkdir(parents=True, exist_ok=True)
    raw = (source / 'labels.json').read_bytes()
    labels = json.loads(raw)['labels']
    groups = {'train': [], 'validation': [], 'test': []}
    paths = []
    volumes = set()
    for key, row in labels.items():
        volume = row['volume_id']
        volumes.add(volume)
        group = 'test' if volume in TEST else 'validation' if volume in VALID else 'train'
        groups[group].append(dict(index=len(paths), id=key, volume=volume, label=row['label'], sub=row['sub']))
        paths.append(source / 'volumes' / volume / 'images' / row['page_file'])
    if TEST & VALID or (TEST | VALID) - volumes or len(volumes) != 129 or len(paths) != 26849:
        raise ValueError('Expected the audited 129-volume v2 snapshot and disjoint reserved volumes')
    split = {'sha256': hashlib.sha256(raw).hexdigest()}
    for name, rows in groups.items():
        split[name] = dict(volumes=sorted({r['volume'] for r in rows}), counts=Counter(r['label'] for r in rows))
        print(name, len(rows), split[name]['counts'], flush=True)
    (out / 'split.json').write_text(json.dumps(split, indent=2))
    tmp = out / 'crops.tmp.npy'
    data = np.lib.format.open_memmap(tmp, 'w+', np.uint8, (len(paths), 256, 256, 3))
    with ThreadPoolExecutor(max_workers=12) as pool:
        for start in range(0, len(paths), 512):
            for i, pixels in enumerate(pool.map(crop, paths[start:start + 512]), start):
                data[i] = pixels
            if start % 4096 == 0:
                print(i + 1, '/', len(paths), flush=True)
    del data
    tmp.replace(out / 'crops.npy')
    (out / 'pages.json').write_text(json.dumps(groups, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('out', type=Path)
    args = parser.parse_args()
    prepare(args.source, args.out)
