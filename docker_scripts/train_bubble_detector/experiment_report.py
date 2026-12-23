"""Standalone French experiment report, charts, and a print-ready PDF."""
from __future__ import annotations

import argparse
import html
import json
from collections import defaultdict
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from experiment import read_history
from experiment_data import write_json


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def pct(value):
    return f"{value * 100:.2f}".replace(".", ",") + " %"


def points(value):
    return f"{value * 100:+.2f}".replace(".", ",") + " pt"


def plots(run_dir, summary):
    assets = run_dir / "assets"
    assets.mkdir(exist_ok=True)
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "axes.spines.top": False, "axes.spines.right": False, "axes.labelcolor": "#334155", "text.color": "#0f172a", "axes.titleweight": "bold", "figure.facecolor": "white", "axes.facecolor": "white", "savefig.facecolor": "white"})
    history = read_history(run_dir)
    fig, axes = plt.subplots(1, 2, figsize=(11, 3.1), constrained_layout=True)
    for key, label, color in (("metrics/mAP50(B)", "mAP50", "#0284c7"), ("metrics/mAP50-95(B)", "mAP50-95", "#059669")):
        axes[0].plot([r["epoch"] for r in history], [100 * r[key] for r in history], label=label, color=color, lw=2)
    axes[0].axvline(summary["best_epoch"], color="#64748b", linestyle="--", lw=1, label=f"Meilleure époque : {summary['best_epoch']}")
    axes[0].set(xlabel="Époque", ylabel="Validation (%)", ylim=(50, 101), title="Validation pendant l'entraînement (lots rectangulaires)")
    axes[0].legend(fontsize=8, loc="lower right")
    axes[0].grid(axis="y", alpha=.15)
    axes[1].plot([r["epoch"] for r in history], [r["train/box_loss"] for r in history], label="Apprentissage", color="#0284c7")
    axes[1].plot([r["epoch"] for r in history], [r["val/box_loss"] for r in history], label="Validation", color="#f59e0b")
    axes[1].set(xlabel="Époque", ylabel="Perte de localisation", title="Précision des cadres")
    axes[1].legend(fontsize=8)
    axes[1].grid(axis="y", alpha=.15)
    fig.savefig(assets / "training.png", dpi=180)
    plt.close(fig)
    labels = ["mAP50", "mAP50-95", "Précision", "Rappel", "F1 @ IoU 0,50", "F1 @ IoU 0,75"]
    keys = ["mAP50", "mAP50_95", "precision50", "recall50", "f1_50", "f1_75"]
    fig, ax = plt.subplots(figsize=(10, 3.4), constrained_layout=True)
    x = np.arange(len(keys))
    for offset, name, label, color in ((-.18, "production", "Modèle actuel", "#94a3b8"), (.18, "candidate", "Nouveau YOLO26n", "#059669")):
        values = [summary[name][k] * 100 for k in keys]
        bars = ax.bar(x + offset, values, .34, label=label, color=color)
        for b, v in zip(bars, values):
            ax.text(b.get_x() + b.get_width()/2, v + .18, f"{v:.2f}", ha="center", fontsize=7)
    ax.set_xticks(x, labels, fontsize=8)
    ax.set_ylim(min(85, min(summary[n][k] * 100 for n in ("production", "candidate") for k in keys) - 2), 101.8)
    ax.set_ylabel("Score (%) - axe resserré")
    ax.legend(loc="lower left", fontsize=9)
    ax.grid(axis="y", alpha=.15)
    fig.savefig(assets / "comparison.png", dpi=180)
    plt.close(fig)
    fig, ax = plt.subplots(figsize=(10, 2.8), constrained_layout=True)
    for name, label, color in (("production", "Actuel", "#64748b"), ("candidate", "Nouveau", "#059669")):
        data = read(run_dir / f"evaluation/{name}_val_metrics.json")["validation_threshold_sweep"]
        ax.plot([p["confidence"] for p in data], [p["f1_50"] * 100 for p in data], lw=2, label=label, color=color)
    ax.axvline(.45, color="#f59e0b", linestyle="--", label="Seuil actuel : 0,45")
    ax.set(xlabel="Seuil de confiance", ylabel="F1 validation (%)", title="Choix du seuil sur la validation uniquement")
    ax.legend(fontsize=8)
    ax.grid(axis="y", alpha=.15)
    fig.savefig(assets / "thresholds.png", dpi=180)
    plt.close(fig)
    if "resolution_study" in summary:
        study = summary["resolution_study"]
        models = [summary["production"], study["train800_infer800"], study["train800_infer1280"], study["train1280_infer1280"]]
        names = ["Actuel 800", "Initial 800\nInférence 800", "Initial 800\nInférence 1280", "Initial 1280\nInférence 1280"]
        if "refinement_study" in summary:
            models.append(summary["candidate"])
            names.append(f"Sélection finale\n{summary['candidate']['input_size']} pixels")
        fig, ax = plt.subplots(figsize=(10, 3.1), constrained_layout=True)
        x = np.arange(len(models))
        ax.bar(x-.18, [m["mAP50_95"]*100 for m in models], .35, color="#0284c7", label="mAP50-95")
        ax.bar(x+.18, [m["f1_50"]*100 for m in models], .35, color="#059669", label="F1 @ IoU 0,50, seuil 0,45")
        ax.set_xticks(x, names, fontsize=8)
        ax.set(ylim=(min(85, min(m["mAP50_95"] for m in models)*100-2),101), ylabel="Score (%) - axe resserré", title="La résolution d'inférence et celle d'apprentissage")
        ax.legend(loc="lower left", fontsize=8)
        ax.grid(axis="y", alpha=.15)
        fig.savefig(assets / "resolution.png", dpi=180)
        plt.close(fig)
    if "refinement_study" in summary:
        study = summary["refinement_study"]
        candidates = study["candidates"]
        fig, ax = plt.subplots(figsize=(10, 3), constrained_layout=True)
        x = np.arange(len(candidates))
        for key, label, color in (("mAP50_95", "mAP50-95", "#0284c7"), ("f1_50", "F1 à 0,45", "#059669")):
            ax.plot(x, [c["validation"][key]*100 for c in candidates], marker="o", lw=2, color=color, label=label)
        selected = next(i for i, c in enumerate(candidates) if c["name"] == study["selected"])
        ax.axvline(selected, color="#94a3b8", lw=1, linestyle="--", label="Version retenue")
        ax.set_xticks(x, [c["name"] for c in candidates], fontsize=8)
        ax.set(ylabel="Validation (%) - axe resserré", title="Boucle de raffinement : décider sans le test")
        ax.grid(axis="y", alpha=.15)
        ax.legend(fontsize=8, loc="lower right")
        fig.savefig(assets / "refinement.png", dpi=180)
        plt.close(fig)


def refinement_rows(summary):
    study = summary.get("refinement_study")
    if not study:
        return []
    return [(c["name"], str(c["imgsz"]), pct(c["validation"]["mAP50_95"]), pct(c["validation"]["f1_50"]), str(c.get("mining", {}).get("effective_pages", 935)), "Retenu" if c["name"] == study["selected"] else "Comparé") for c in study["candidates"]]


def refinement_schedule(study):
    rounds = [c for c in study["candidates"] if c["name"].startswith("Raffinement")]
    epochs = max((read(Path(c["run_dir"]) / "experiment.json")["config"]["epochs"] for c in rounds), default=24)
    text = f"Les passes à la résolution retenue reprennent les meilleurs poids : AdamW, taux initial 0,0001 puis divisé par deux à chaque passe, maximum {epochs} époques, patience 10. Arrêt après deux passes sans progrès. Mosaïque désactivée, translations et variations d'échelle réduites, poids de localisation augmenté."
    adaptation = study.get("resolution_adaptation")
    if adaptation:
        text += f" Un essai supplémentaire adapte progressivement les poids retenus à {adaptation['target_imgsz']} pixels : batch {adaptation['batch']}, taux {adaptation['lr']}, maximum {adaptation['epochs']} époques, patience 12. Il répond à la demande de tester une résolution plus grande sans repartir de COCO."
    scan = study.get("checkpoint_scan")
    if scan:
        text += f" Enfin, {scan['checked']} checkpoints sauvegardés sont comparés sur la validation avec l'entrée carrée et le prétraitement de l'application. {scan['cpu_confirmed']} candidats supplémentaires satisfont les garde-fous et sont confirmés en ONNX sur CPU avant toute promotion. Cela contrôle l'écart avec les lots rectangulaires de validation pendant l'entraînement."
    return text


def calibration_note(summary):
    study = summary.get("calibration_study")
    if not study:
        return ""
    previous, calibrated = study["fixed_threshold_test"], study["calibrated_test"]
    low, high = study["uncertainty"]["delta_f1_50_95ci"]
    return f"Sur les mêmes poids du modèle actuel, le seuil {study['confidence']}, choisi sur la validation, fait passer les bulles manquées de {previous['fn50']} à {calibrated['fn50']} et les faux positifs de {previous['fp50']} à {calibrated['fp50']}. Le F1 passe de {pct(previous['f1_50'])} à {pct(calibrated['f1_50'])}, soit {points(calibrated['f1_50']-previous['f1_50'])}. IC95 % de cet écart par chapitre : [{points(low)} ; {points(high)}]. Il s'agit d'un réglage du seuil, sans changement de poids ni coût d'inférence supplémentaire. Cette proposition n'a pas été appliquée dans l'application."


def examples(run_dir, summary):
    manifest = read(run_dir / "dataset/manifest.json")
    metadata = {p["page_id"]: p for p in manifest["splits"]["test"]}
    old = {p["page_id"]: p for p in read(run_dir / "evaluation/production_test_pages.json")}
    new = {p["page_id"]: p for p in read(run_dir / "evaluation/candidate_test_pages.json")}
    predictions = {name: {p["page_id"]: p for p in read(run_dir / f"evaluation/{name}_test_predictions.json")["records"]} for name in ("production", "candidate")}
    def errors(p):
        return p["fp50"] + p["fn50"]
    ranked = sorted(new, key=lambda pid: (errors(old[pid])-errors(new[pid]), errors(old[pid])))
    selected = []
    best_caption = "Plus grand gain en nombre d'erreurs" if errors(old[ranked[-1]]) > errors(new[ranked[-1]]) else "Cas le plus favorable, sans gain de détection"
    worst_caption = "Régression à examiner" if errors(old[ranked[0]]) < errors(new[ranked[0]]) else "Cas le moins favorable, sans régression"
    for pid, caption in ((ranked[-1], best_caption), (ranked[0], worst_caption)):
        if pid not in [p[0] for p in selected]:
            selected.append((pid, caption))
    # A typical correct page helps judge box tightness, not just edge cases.
    typical = next((pid for pid in sorted(new) if errors(new[pid]) == errors(old[pid]) == 0 and len(metadata[pid]["boxes"]) >= 8 and pid not in [p[0] for p in selected]), None)
    if typical is not None:
        selected.append((typical, "Page correcte pour les deux modèles"))
    font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 20)
    small = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 17)
    output = []
    for number, (pid, caption) in enumerate(selected, 1):
        page = metadata[pid]
        im = Image.open(run_dir / "dataset" / page["image"]).convert("RGB")
        canvas = Image.new("RGB", (1500, 1120), "#f1f5f9")
        draw = ImageDraw.Draw(canvas)
        title = f"Page {pid} - chapitre {page['chapter_number']} - {caption}"
        draw.text((20, 14), title, fill="#0f172a", font=font)
        details = []
        for column, name in enumerate(("truth", "production", "candidate")):
            view = im.copy()
            pen = ImageDraw.Draw(view)
            if name == "truth":
                boxes = [b["xyxy"] for b in page["boxes"]]
                label = f"Annotations : {len(boxes)} zones"
                color = "#2563eb"
            else:
                record = new[pid] if name == "candidate" else old[pid]
                pred = predictions[name][pid]["predictions"]
                boxes = [p[:4] for p in pred if p[4] >= .45]
                label = f"{'Nouveau' if name == 'candidate' else 'Actuel'} : {record['fn50']} manquée(s), {record['fp50']} fausse(s)"
                color = "#059669" if name == "candidate" else "#d97706"
                details.append({"model": name, "fn": record["fn50"], "fp": record["fp50"]})
            for box in boxes:
                pen.rectangle(box, outline=color, width=max(3, im.width // 300))
            view.thumbnail((480, 1010))
            canvas.paste(view, (column * 500 + (500-view.width)//2, 92))
            draw.text((column*500+14, 56), label, fill="#0f172a", font=small)
        file = f"example_{number}.png"
        canvas.save(run_dir / "assets" / file)
        focus_indices = new[pid]["missed_truth_indices"] or old[pid]["missed_truth_indices"]
        focus = page["boxes"][focus_indices[0]]["xyxy"] if focus_indices else None
        if focus is None:
            for name, metrics in (("candidate", new), ("production", old)):
                indices = metrics[pid]["false_positive_indices"]
                if indices:
                    focus = predictions[name][pid]["predictions"][indices[0]][:4]
                    break
        detail_file = None
        if focus is not None:
            x1,y1,x2,y2 = focus
            cx, cy = (x1+x2)/2, (y1+y2)/2
            w,h = max(x2-x1+100,180), max(y2-y1+100,180)
            region = (max(0,int(cx-w/2)), max(0,int(cy-h/2)), min(im.width,int(cx+w/2)), min(im.height,int(cy+h/2)))
            zoom = Image.new("RGB", (1350,410), "#f1f5f9")
            for column,name in enumerate(("truth","production","candidate")):
                view = im.copy()
                boxes = [b["xyxy"] for b in page["boxes"]] if name == "truth" else [p[:4] for p in predictions[name][pid]["predictions"] if p[4] >= .45]
                pen = ImageDraw.Draw(view)
                color = {"truth":"#2563eb","production":"#d97706","candidate":"#059669"}[name]
                for box in boxes:
                    pen.rectangle(box, outline=color, width=3)
                crop = ImageOps.contain(view.crop(region), (420,350), Image.Resampling.LANCZOS)
                zoom.paste(crop,(column*450+(450-crop.width)//2,50+(350-crop.height)//2))
                ImageDraw.Draw(zoom).text((column*450+15,12), {"truth":"Annotations","production":"Actuel","candidate":"Nouveau"}[name], font=font, fill="#0f172a")
            detail_file = f"detail_{number}.png"
            zoom.save(run_dir / "assets" / detail_file)
        output.append({"image": file, "detail_image": detail_file, "page_id": pid, "chapter": page["chapter_number"], "caption": caption, "details": details})
    write_json(run_dir / "examples.json", output)
    return output


def calibration_examples(run_dir, summary):
    if "calibration_study" not in summary:
        return []
    metadata = {p["page_id"]: p for p in read(run_dir / "dataset/manifest.json")["splits"]["test"]}
    old = {p["page_id"]: p for p in read(run_dir / "evaluation/production_test_pages.json")}
    new = {p["page_id"]: p for p in read(run_dir / "evaluation/production_calibrated_test_pages.json")}
    predictions = {p["page_id"]: p for p in read(run_dir / "evaluation/production_test_predictions.json")["records"]}
    gained = max(new, key=lambda pid: (old[pid]["fn50"]-new[pid]["fn50"], -pid))
    added = max(new, key=lambda pid: (new[pid]["fp50"]-old[pid]["fp50"], -pid))
    threshold = summary["calibration_study"]["confidence"]
    font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 22)
    output = []
    for index, (pid, label) in enumerate(((gained, "Bulles récupérées au seuil proposé"), (added, "Fausses détections ajoutées au seuil proposé")), 1):
        page = metadata[pid]
        recovered = sorted(set(old[pid]["missed_truth_indices"])-set(new[pid]["missed_truth_indices"]))
        added_fp = sorted(set(new[pid]["false_positive_indices"])-set(old[pid]["false_positive_indices"]))
        if index == 1 and recovered:
            focus = page["boxes"][recovered[0]]["xyxy"]
        elif added_fp:
            focus = predictions[pid]["predictions"][added_fp[0]][:4]
        else:
            continue
        im = Image.open(run_dir / "dataset" / page["image"]).convert("RGB")
        x1,y1,x2,y2 = focus
        cx,cy = (x1+x2)/2,(y1+y2)/2
        w,h = max(x2-x1+160,360),max(y2-y1+120,260)
        region = (max(0,int(cx-w/2)),max(0,int(cy-h/2)),min(im.width,int(cx+w/2)),min(im.height,int(cy+h/2)))
        canvas = Image.new("RGB",(1500,520),"#f1f5f9")
        for column, (score_threshold,title,color) in enumerate(((None,"Annotations","#2563eb"),(.45,"Actuel - seuil 0,45","#d97706"),(threshold,f"Proposé - seuil {threshold}","#059669"))):
            view = im.copy()
            boxes = [b["xyxy"] for b in page["boxes"]] if score_threshold is None else [p[:4] for p in predictions[pid]["predictions"] if p[4] >= score_threshold]
            for box in boxes:
                ImageDraw.Draw(view).rectangle(box,outline=color,width=3)
            crop = ImageOps.contain(view.crop(region),(480,440),Image.Resampling.LANCZOS)
            canvas.paste(crop,(column*500+(500-crop.width)//2,65+(440-crop.height)//2))
            ImageDraw.Draw(canvas).text((column*500+15,15),title,font=font,fill="#0f172a")
        file = f"calibration_{index}.png"
        canvas.save(run_dir / "assets" / file)
        caption = f"{label} - page {pid}, chapitre {page['chapter_number']}. Sur cette page : manquées {old[pid]['fn50']} → {new[pid]['fn50']}, fausses {old[pid]['fp50']} → {new[pid]['fp50']}."
        output.append({"image": file,"page_id":pid,"chapter":page["chapter_number"],"caption":caption,"crop":region,"threshold":threshold})
    write_json(run_dir / "calibration_examples.json",output)
    return output


def build_report(run_dir, pdf_path):
    run_dir = Path(run_dir).resolve()
    summary = read(run_dir / "comparison.json")
    manifest = read(run_dir / "dataset/manifest.json")
    complete = read(run_dir / "training_complete.json")
    environment = read(run_dir / "experiment.json")
    resolution = environment["config"]["imgsz"]
    batch = environment["config"]["batch"]
    refinement = summary.get("refinement_study")
    training_totals = f"{complete['epochs_completed']} époques · modèle retenu à l'époque {summary['best_epoch']} · {complete['elapsed_seconds']/60:.1f} min d'entraînement"
    if refinement:
        training_totals = f"{refinement['total_epochs']} époques cumulées · {refinement['total_training_seconds']/60:.1f} min de calcul · version retenue : {refinement['selected']}"
    mosaic_note = (f"Mosaïque à 0,5, désactivée à l'époque 91." if complete['epochs_completed'] >= 91 else f"Mosaïque à 0,5. Sa désactivation prévue à l'époque 91 n'a pas été atteinte : arrêt à l'époque {complete['epochs_completed']}.")
    baseline = read(run_dir / "baseline/provenance.json")
    old, new = summary["production"], summary["candidate"]
    delta = new["f1_50"] - old["f1_50"]
    old_errors, new_errors = old["fp50"] + old["fn50"], new["fp50"] + new["fn50"]
    low, high = summary["uncertainty"]["delta_f1_50_95ci"]
    if delta > 0 and low > 0:
        verdict = "Le nouveau modèle améliore la détection sur ce test."
    elif delta > 0:
        verdict = "Un gain mesuré, mais encore incertain à l'échelle des chapitres."
    elif delta < 0 and new["mAP50_95"] > old["mAP50_95"]:
        verdict = "Des cadres plus précis, mais un F1 inférieur au seuil actuel."
    elif delta < 0:
        verdict = "Le réentraînement ne justifie pas de remplacer le modèle actuel."
    else:
        verdict = "Les deux modèles sont à égalité sur le F1 de ce test."
    if new["mAP50_95"] > old["mAP50_95"]:
        nuance = f"La précision de localisation progresse de {points(new['mAP50_95']-old['mAP50_95'])} en mAP50-95."
    else:
        nuance = f"La mAP50-95 baisse de {abs(new['mAP50_95']-old['mAP50_95'])*100:.2f} points.".replace(".", ",", 1)
    write_json(run_dir / "verdict.json", {"verdict": verdict, "delta_f1": delta, "delta_map50_95": new["mAP50_95"] - old["mAP50_95"], "ci95": [low, high], "old_errors": old_errors, "new_errors": new_errors})
    plots(run_dir, summary)
    samples = examples(run_dir, summary)
    threshold_samples = calibration_examples(run_dir, summary)
    table_rows = [("mAP50", pct(old["mAP50"]), pct(new["mAP50"])), ("mAP50-95", pct(old["mAP50_95"]), pct(new["mAP50_95"])), ("Précision @ IoU 0,50", pct(old["precision50"]), pct(new["precision50"])), ("Rappel @ IoU 0,50", pct(old["recall50"]), pct(new["recall50"])), ("F1 @ IoU 0,50", pct(old["f1_50"]), pct(new["f1_50"])), ("F1 @ IoU 0,75", pct(old["f1_75"]), pct(new["f1_75"])), ("Bulles manquées", str(old["fn50"]), str(new["fn50"])), ("Faux positifs", str(old["fp50"]), str(new["fp50"])), ("Pages sans erreur @ IoU 0,50", f"{old['perfect_pages50']} / {old['pages']}", f"{new['perfect_pages50']} / {new['pages']}"), ("ONNX FP32", f"{old['model_bytes']/1e6:.2f} Mo", f"{new['model_bytes']/1e6:.2f} Mo"), ("Inférence CPU médiane", f"{summary['latency']['production']['median_ms']:.1f} ms", f"{summary['latency']['candidate']['median_ms']:.1f} ms")]
    loc_low, loc_high = summary['uncertainty']['delta_f1_75_95ci']
    uncertainty = f"Écart F1 à IoU 0,50 : {points(delta)} ; intervalle à 95 % : [{points(low)} ; {points(high)}]. À IoU 0,75, l'écart est {points(new['f1_75']-old['f1_75'])}, IC95 % [{points(loc_low)} ; {points(loc_high)}]. Bootstrap apparié de 5 000 tirages, regroupé sur les {summary['uncertainty']['independent_test_chapters']} chapitres de test."
    protocol = f"Entrée {resolution} × {resolution} pour le candidat, 800 × 800 pour l'actuel ; ONNX FP32 sur CPU, seuil 0,45, suppression des doublons à IoU 0,90. Les cadres sont arrondis comme dans le worker. La mAP utilise tous les scores dès 0,001 et les IoU de 0,50 à 0,95. Le F1, la précision et le rappel du tableau utilisent le seuil fixe 0,45."
    limitations = ["Le split historique du modèle actuel n'est pas disponible : il a pu voir certaines pages du test. Les chapitres de test sont en revanche exclus de tout apprentissage et de toute sélection du nouveau modèle.", "Le prétraitement commun utilise OpenCV pour reproduire le letterbox du navigateur. Il peut différer légèrement du redimensionnement Canvas de Chromium. Ce bilan ne mesure pas le débit final WASM ou WebGPU.", "Les chiffres portent sur les pages One Piece terminées disponibles dans la base, principalement les chapitres 1 à 68. Ils ne permettent pas de conclure pour d'autres séries, langues ou scans.", "Une seule graine, 42, pour les entraînements et leurs raffinements. Le bootstrap mesure la variabilité des chapitres du test ; il ne mesure pas la variabilité entre graines d'apprentissage."]
    study_rows = []
    resolution_html = ""
    if "resolution_study" in summary:
        study = summary["resolution_study"]
        limitations.append("Le test figé avait déjà été évalué pour le premier entraînement à 800 px avant la demande de cette seconde expérience. Il reste exclu des gradients et de la sélection des checkpoints, mais cette comparaison est un suivi exploratoire, pas un nouveau test aveugle.")
        entries = [("Actuel 800", old, "production"), ("Initial 800 / testé 800", study["train800_infer800"], "train800_infer800"), ("Initial 800 / testé 1280", study["train800_infer1280"], "train800_infer1280"), ("Initial 1280 / testé 1280", study["train1280_infer1280"], "initial1280" if refinement else "candidate")]
        if refinement:
            entries.append((f"Sélection finale / {resolution}", new, "candidate"))
        for label, metric, latency_key in entries:
            study_rows.append((label, pct(metric["mAP50_95"]), pct(metric["f1_50"]), str(metric["fn50"]), str(metric["fp50"]), f"{summary['latency'][latency_key]['median_ms']:.1f} ms"))
        rendered_rows = ''.join('<tr>' + ''.join(f'<td>{html.escape(c)}</td>' for c in row) + '</tr>' for row in study_rows)
        resolution_html = f'<section><h2>800 ou 1 280 pixels : séparer les effets</h2><p>Les originaux font généralement 958 × 1 500 px. À 800, leur contenu utile mesure environ 511 × 800 px ; à 1 280, environ 817 × 1 280 px. Le nombre de pixels calculés est multiplié par 2,56.</p><img src="assets/resolution.png" alt="Comparaison des résolutions"><table><tr><th>Apprentissage / inférence</th><th>mAP50-95</th><th>F1 à 0,45</th><th>Manquées</th><th>Fausses</th><th>CPU médian</th></tr>{rendered_rows}</table><p>Le contrôle « appris 800 / testé 1280 » utilise exactement les mêmes poids que le premier candidat. Le second entraînement part des mêmes poids officiels, avec les mêmes chapitres, graine, augmentations et limite de 100 époques. Le batch passe de 32 à 16 pour la mémoire ; l’accumulation conserve un batch nominal de 64.</p><p class="note">Le test est le même que dans le premier bilan et a donc déjà été observé. Aucun exemple de test n’entre dans l’apprentissage ou le choix du checkpoint. Il s’agit d’un suivi exploratoire sur un jeu figé.</p></section>'
    refinement_html = ""
    training_note = f"Départ : poids officiels YOLO26n préentraînés sur COCO. Résolution {resolution}, batch {batch}, graine 42, AdamW, précision mixte. Maximum 100 époques, patience 20 ; meilleure mAP50-95 de validation retenue. Pas de retournement du texte. {mosaic_note}"
    if refinement:
        rr = ''.join('<tr>' + ''.join(f'<td>{html.escape(c)}</td>' for c in row) + '</tr>' for row in refinement_rows(summary))
        refinement_html = f'<section><h2>Apprendre des pages difficiles</h2><p>Version retenue : <strong>{html.escape(refinement["selected"])}</strong>. {refinement["total_epochs"]} époques et {refinement["total_training_seconds"]/60:.1f} minutes de calcul au total pour les variantes comparées.</p><img src="assets/refinement.png" alt="Validation des raffinements"><table><tr><th>Version</th><th>Pixels</th><th>mAP50-95 val.</th><th>F1 val.</th><th>Pages présentées / époque</th><th>Décision</th></tr>{rr}</table><p>Les 935 pages uniques d’apprentissage sont conservées. Le score de difficulté combine bulles manquées, fausses détections et précision des cadres à IoU 0,75 et 0,90, en modérant l’effet du nombre de bulles. Les 20 % les plus difficiles passent jusqu’à trois fois par époque, les 20 % suivants jusqu’à deux fois. Seules les pages avec erreur sont renforcées. Les étiquettes humaines restent identiques.</p><p>Chaque passe repart des meilleurs poids retenus : AdamW, taux initial 0,0001 puis divisé par deux à chaque passe, {refinement["epochs_per_round"]} époques au maximum, patience 10, aucune mosaïque, translations et variations d’échelle réduites, poids de localisation augmenté. Arrêt après deux passes sans progrès.</p><p class="note">Promotion fixée avant la boucle : mAP50-95 de validation en hausse de plus de 0,02 point, baisse de F1 limitée à 0,10 point et de rappel à 0,20 point, seuil 0,45. Le test ne sert ni à sélectionner les pages difficiles ni à conserver une version. Les variantes refusées restent consultables.</p></section>'
        training_note = f"La courbe montre la version retenue ({html.escape(refinement['selected'])}) et son propre numéro d'époque. Les deux départs utilisent les poids officiels COCO ; les passes de raffinement repartent d'un checkpoint retenu. Résolution finale {resolution}, batch {batch}, graine 42, AdamW et précision mixte. Les paramètres et l'ascendance exacte sont conservés dans improvement.json et delivery_provenance.json."
    split_rows = [(name, str(s["pages"]), str(s["bubbles"]), str(len(s["chapters"])), str(s["negative_pages"])) for name, s in manifest["split_stats"].items()]
    tuned = []
    for name, label in (("production", "Actuel"), ("candidate", "Nouveau")):
        m = summary[name]["validation_selected_threshold_metrics"]
        tuned.append((label, str(m["confidence"]), pct(m["f1_50"]), str(m["fn50"]), str(m["fp50"])))
    html_rows = ''.join('<tr>' + ''.join(f'<td>{html.escape(c)}</td>' for c in row) + '</tr>' for row in table_rows)
    if refinement:
        start = refinement_html.index('<p>Chaque passe repart')
        end = refinement_html.index('</p>', start) + 4
        refinement_html = refinement_html[:start] + '<p>' + html.escape(refinement_schedule(refinement)) + '</p>' + refinement_html[end:]
    splits_html = ''.join('<tr>' + ''.join(f'<td>{html.escape(c)}</td>' for c in row) + '</tr>' for row in split_rows)
    examples_html = ''.join(f'<figure><img src="assets/{s["image"]}" alt="Comparaison des détections sur la page {s["page_id"]}"><figcaption>{html.escape(s["caption"])} · page {s["page_id"]}, chapitre {s["chapter"]}. Bleu : annotations ; orange : actuel ; vert : nouveau.</figcaption></figure>' for s in samples)
    for sample in samples:
        if sample.get("detail_image"):
            marker = f'<figcaption>{html.escape(sample["caption"])}'
            examples_html = examples_html.replace(marker, f'<img src="assets/{sample["detail_image"]}" alt="Zoom sur une erreur de détection">' + marker)
    tuned_html = ''.join('<tr>' + ''.join(f'<td>{html.escape(c)}</td>' for c in row) + '</tr>' for row in tuned)
    report = f'''<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>One Piece · YOLO26n · bilan final</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#f1f5f9;color:#0f172a;font:16px/1.6 'Segoe UI',sans-serif}}header{{background:#0b1220;color:#f8fafc;padding:64px max(24px,calc((100vw - 1100px)/2))}}header small{{letter-spacing:3px;color:#5eead4}}h1{{font-size:48px;line-height:1.15;letter-spacing:-1.6px;max-width:880px}}header p{{color:#cbd5e1;max-width:820px}}main{{max-width:1150px;margin:32px auto;padding:0 24px}}section{{background:white;border:1px solid #dbe3ed;border-radius:18px;padding:30px;margin:24px 0}}h2{{font-size:26px;letter-spacing:-.5px}}.grid{{display:grid;grid-template-columns:repeat(3,1fr);gap:22px}}.stat{{padding:22px;border-left:3px solid #059669;background:#f8fafc}}.stat strong{{display:block;font-size:32px}}small,figcaption{{color:#64748b}}table{{border-collapse:collapse;width:100%;font-size:14px}}th,td{{padding:11px 12px;border-bottom:1px solid #e2e8f0;text-align:left}}th{{background:#f1f5f9}}td:last-child{{font-weight:600}}img{{width:100%;height:auto}}figure{{margin:20px 0 40px}}.note{{border-left:3px solid #f59e0b;background:#fffbeb;padding:15px 22px}}code{{overflow-wrap:anywhere;font-size:12px}}a{{color:#0284c7}}@media(max-width:700px){{.grid{{grid-template-columns:1fr}}h1{{font-size:36px}}section{{padding:18px}}}}</style>
<header><small>PONEGLYPH / RECHERCHE APPLIQUÉE / 20 OCTOBRE 2026</small><h1>One Piece.<br>YOLO26n à {resolution} pixels.</h1><p>{html.escape(verdict)} {html.escape(nuance)}</p><p>YOLO26n · RTX 5090 · {html.escape(training_totals)}</p></header><main>
<div class="grid"><div class="stat"><small>TEST FIGÉ</small><strong>{new['pages']} pages</strong>{new['bubbles']} zones de texte</div><div class="stat"><small>F1 DU NOUVEAU @ 0,45</small><strong>{pct(new['f1_50'])}</strong>{points(delta)} face à l'actuel</div><div class="stat"><small>ERREURS DE DÉTECTION</small><strong>{old_errors} → {new_errors}</strong>faux positifs + bulles manquées</div></div>
<section><h2>Ce que montrent les mesures</h2><p>{html.escape(verdict)} {html.escape(nuance)}</p><p class="note">{html.escape(uncertainty)}</p><img src="assets/comparison.png" alt="Comparaison des scores"><table><tr><th>Mesure sur le test</th><th>Actuel</th><th>Nouveau</th></tr>{html_rows}</table><p><small>{html.escape(protocol)} Le temps CPU exclut le décodage et le pré/post-traitement ; 4 threads, 100 passages alternés après chauffe.</small></p></section>
{resolution_html}{refinement_html}<section><h2>Un jeu de données traçable</h2><p>{manifest['source_page_count']} pages One Piece lues dans la base. {sum(s['pages'] for s in manifest['split_stats'].values())} pages terminées retenues, avec toutes leurs annotations validées, y compris les pages sans texte. 58 pages inachevées ou en relecture exclues.</p><table><tr><th>Split</th><th>Pages</th><th>Zones</th><th>Chapitres</th><th>Sans texte</th></tr>{splits_html}</table><p>Aucun identifiant de page, chapitre ou hash de pixels commun entre les splits. Aucun doublon exact de page trouvé. Deux cadres recadrés aux limites de l'image ; une annotation géométrique dupliquée retirée. Aucun échec de téléchargement ni annotation invalide.</p><p>Les images originales ont été téléchargées depuis le stockage privé du projet et sauvegardées sans perte. Le manifeste conserve les IDs, dimensions, coordonnées, chapitres et hashes.</p></section>
<section><h2>L'apprentissage et la sélection</h2><img src="assets/training.png" alt="Courbes d'apprentissage"><p>{training_note}</p><p>Validation au format sans NMS, identique à la tête exportée. La sélection du meilleur modèle utilise uniquement la validation. Le test n'intervient ni dans l'arrêt ni dans le choix du modèle.</p></section>
<section><h2>Le seuil mérite aussi d'être mesuré</h2><img src="assets/thresholds.png" alt="F1 selon le seuil de confiance"><p>Analyse complémentaire : chaque seuil ci-dessous maximise le F1 sur la validation dans une grille de 0,10 à 0,85 par pas de 0,025. Les scores ci-dessous sont ensuite mesurés sur le test figé. Le tableau principal conserve le seuil de production 0,45.</p><table><tr><th>Modèle</th><th>Seuil choisi en validation</th><th>F1 test</th><th>Manquées</th><th>Fausses</th></tr>{tuned_html}</table></section>
<section><h2>Regarder les erreurs</h2><p>Exemples choisis par règle après l'évaluation : plus grand gain, plus grande régression, puis une page correcte pour les deux. Ils servent à l'analyse, pas au réglage de l'entraînement.</p>{examples_html}</section>
<section><h2>Limites et décision</h2>{''.join(f'<p>{html.escape(s)}</p>' for s in limitations)}<p><strong>Le modèle en service reste en place pour notre revue.</strong> Le nouvel ONNX et les poids PyTorch sont livrés localement. Aucune publication ni mise en production n'a été effectuée.</p></section>
<section><h2>Reproduire et vérifier</h2><p>PyTorch {environment['torch']} · CUDA {environment['cuda']} · Ultralytics {environment['ultralytics']} · {environment['gpu']}.</p><p>Référence exacte : <a href="{html.escape(baseline['url'])}">détecteur ReaderNet à la révision {baseline['revision'][:12]}</a>.</p><p>Artefacts : <code>artifacts/onepiece_bubble_yolo26n.pt</code>, <code>artifacts/onepiece_bubble_yolo26n.onnx</code>. Résultats bruts : <code>comparison.json</code>, <code>evaluation/*_metrics.json</code>, prédictions par page, manifeste, logs, courbes, configuration complète et versions Python.</p><p>ONNX SHA-256 : <code>{new['model_sha256']}</code>.</p><p>Références techniques : <a href="https://docs.ultralytics.com/models/yolo26/">YOLO26</a> · <a href="https://docs.ultralytics.com/guides/end2end-detection/">tête sans NMS</a> · <a href="https://docs.ultralytics.com/modes/val/">validation</a>.</p></section></main></html>'''
    (run_dir / "report.html").write_text(report, encoding="utf-8")
    if calibration_note(summary):
        threshold_figures = ''.join(f'<figure><img src="assets/{s["image"]}" alt="Extrait comparant les seuils"><figcaption>{html.escape(s["caption"])}</figcaption></figure>' for s in threshold_samples)
        report = report.replace('<section><h2>Regarder les erreurs</h2>', '<section><h2>Le seuil du modèle actuel</h2><p>' + html.escape(calibration_note(summary)) + '</p>' + threshold_figures + '</section><section><h2>Regarder les erreurs</h2>')
        (run_dir / "report.html").write_text(report, encoding="utf-8")
    create_pdf(pdf_path, run_dir, summary, manifest, complete, environment, table_rows, split_rows, tuned, samples, verdict, nuance, uncertainty, protocol, limitations, study_rows)
    return summary


def create_pdf(path, run_dir, s, manifest, complete, environment, rows, split_rows, tuned, samples, verdict, nuance, uncertainty, protocol, limitations, study_rows):
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_LEFT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image as RLImage, PageBreak, KeepTogether
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    for name, file in (("Report", "arial.ttf"), ("ReportBold", "arialbd.ttf")):
        pdfmetrics.registerFont(TTFont(name, "C:/Windows/Fonts/" + file))
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(name="BodyFR", fontName="Report", fontSize=9.2, leading=13, textColor=colors.HexColor("#334155"), spaceAfter=9))
    styles.add(ParagraphStyle(name="TitleFR", fontName="ReportBold", fontSize=28, leading=32, textColor=colors.HexColor("#0f172a"), spaceAfter=16))
    styles.add(ParagraphStyle(name="H2FR", fontName="ReportBold", fontSize=17, leading=21, textColor=colors.HexColor("#0f172a"), spaceAfter=12, spaceBefore=6))
    styles.add(ParagraphStyle(name="SmallFR", fontName="Report", fontSize=8, leading=11, textColor=colors.HexColor("#64748b"), spaceAfter=8))
    story = []
    resolution = environment["config"]["imgsz"]
    batch = environment["config"]["batch"]
    width = 174 * mm
    refinement = s.get("refinement_study")
    def p(text, style="BodyFR"):
        return Paragraph(html.escape(str(text)), styles[style])
    def add(text, style="BodyFR"):
        story.append(p(text, style))
    def img(file, max_height=None):
        source = run_dir / "assets" / file
        with Image.open(source) as image:
            w, h = image.size
        scale = min(width/w, (max_height/h if max_height else width/w))
        story.append(RLImage(str(source), width=w*scale, height=h*scale))
        story.append(Spacer(1, 3*mm))
    def table(headers, values, widths):
        data = [[p(c, "SmallFR") for c in headers]] + [[p(c, "SmallFR") for c in row] for row in values]
        t = Table(data, colWidths=[w*width for w in widths], repeatRows=1, hAlign="LEFT")
        t.setStyle(TableStyle([("BACKGROUND", (0,0), (-1,0), colors.HexColor("#e2e8f0")), ("ROWBACKGROUNDS", (0,1), (-1,-1), [colors.white, colors.HexColor("#f8fafc")]), ("LINEBELOW", (0,0), (-1,-1), .4, colors.HexColor("#dbe3ed")), ("VALIGN", (0,0), (-1,-1), "TOP"), ("LEFTPADDING", (0,0), (-1,-1), 9), ("RIGHTPADDING", (0,0), (-1,-1), 9), ("TOPPADDING", (0,0), (-1,-1), 5), ("BOTTOMPADDING", (0,0), (-1,-1), 3)]))
        story.append(t)
        story.append(Spacer(1, 4*mm))
    add("PONEGLYPH  /  EXPÉRIENCE DU 20 OCTOBRE 2026", "SmallFR")
    add(f"One Piece. YOLO26n à {resolution} pixels.", "TitleFR")
    add(verdict)
    add(nuance)
    add(f"Test : {s['candidate']['pages']} pages, {s['candidate']['bubbles']} zones, 11 chapitres. Seuil fixe : 0,45.")
    img("comparison.png", 65*mm)
    table(["Mesure sur le test", "Actuel", "Nouveau"], rows, [.52,.24,.24])
    add(uncertainty, "SmallFR")
    add("Le modèle en service reste en place pour notre revue. Aucun modèle publié ou déployé.", "SmallFR")
    story.append(PageBreak())
    if study_rows:
        add("800 ou 1 280 pixels : séparer les effets", "H2FR")
        add("Les originaux font généralement 958 × 1 500 px. Leur contenu utile est réduit à environ 511 × 800 à l'entrée 800, contre 817 × 1 280 à l'entrée 1 280. Le nombre de pixels calculés augmente d'un facteur 2,56.")
        img("resolution.png", 68*mm)
        table(["Appris / testé", "mAP50-95", "F1 à 0,45", "Manquées", "Fausses", "CPU méd."], study_rows, [.30,.14,.14,.14,.12,.16])
        add("Le contrôle appris à 800 et testé à 1 280 garde exactement les mêmes poids. Le nouvel entraînement à 1 280 repart des mêmes poids officiels, avec les mêmes chapitres, graine, augmentations et maximum de 100 époques. Le batch passe de 32 à 16 ; l'accumulation conserve un batch nominal de 64.")
        add("Le test est le même que dans le bilan à 800 et a déjà été observé. Il reste exclu de l'apprentissage et du choix des checkpoints. Ce suivi exploratoire n'est pas un nouveau test aveugle.")
        story.append(PageBreak())
    if refinement:
        add("Apprendre des pages difficiles", "H2FR")
        add(f"Version retenue : {refinement['selected']}. {refinement['total_epochs']} époques et {refinement['total_training_seconds']/60:.1f} minutes de calcul au total pour toutes les variantes comparées.")
        img("refinement.png", 65*mm)
        table(["Version", "Pixels", "mAP val.", "F1 val.", "Pages / ép.", "Décision"], refinement_rows(s), [.25,.10,.16,.16,.16,.17])
        add("La difficulté est mesurée exclusivement sur les 935 pages uniques d'apprentissage. Le score combine bulles manquées, fausses détections et cadres imprécis à IoU 0,75 et 0,90, en modérant l'effet de la densité de bulles. Les 20 % les plus difficiles passent jusqu'à trois fois par époque, les 20 % suivants jusqu'à deux fois. Les pages sans erreur restent à une présentation ; les annotations humaines restent identiques.")
        add(refinement_schedule(refinement))
        add("Promotion fixée avant la boucle : gain de mAP50-95 de validation supérieur à 0,02 point, perte de F1 au plus 0,10 point et de rappel au plus 0,20 point, seuil 0,45. Le test ne sert ni à choisir les pages ni à conserver les poids. Les variantes refusées restent consultables.")
        story.append(PageBreak())
    add("01 / Des données séparées avant d'apprendre", "H2FR")
    add(f"{manifest['source_page_count']} pages One Piece lues ; 1 350 pages terminées retenues. 58 pages inachevées ou en relecture exclues. Toutes les annotations actives des pages retenues sont validées. Aucun filtrage sur le texte : les zones courtes et les pages sans texte restent présentes.")
    table(["Split", "Pages", "Zones", "Chapitres", "Sans texte"], split_rows, [.19,.16,.20,.22,.23])
    add("Contrôles : aucun ID de page, chapitre ou hash de pixels commun entre les splits ; aucun doublon exact de page ; deux cadres recadrés aux limites de l'image ; un doublon géométrique d'annotation retiré. Aucun échec de téléchargement ni annotation invalide.")
    add("Les pages originales viennent du stockage privé du projet et sont sauvegardées en PNG sans perte. Les coordonnées, dimensions, IDs et hashes sont conservés dans le manifeste.")
    add("02 / Apprentissage et sélection", "H2FR")
    img("training.png", 70*mm)
    if refinement:
        add(f"Courbe de la version retenue : {refinement['selected']}, avec son propre numéro d'époque. Entrée {resolution} × {resolution}, batch {batch}, graine 42, AdamW et précision mixte. Cette passe a terminé {complete['epochs_completed']} époques en {complete['elapsed_seconds']/60:.1f} min ; meilleur checkpoint à l'époque {s['best_epoch']}.")
        add("Les départs à 800 et 1 280 utilisent les poids officiels COCO ; les passes de raffinement reprennent les poids retenus. La configuration complète, les parents et les décisions sont conservés dans improvement.json, experiment.json et delivery_provenance.json. La validation utilise la tête sans NMS destinée à l'export.")
    else:
        add(f"YOLO26n officiel préentraîné sur COCO ; entrée {resolution} × {resolution} ; batch {batch} ; graine 42 ; AdamW ; précision mixte. {complete['epochs_completed']} époques terminées en {complete['elapsed_seconds']/60:.1f} min. Meilleur modèle à l'époque {s['best_epoch']}, choisi sur la mAP50-95 de validation.")
        mosaic_note = "Mosaïque désactivée à l'époque 91." if complete['epochs_completed'] >= 91 else f"Désactivation de la mosaïque prévue à l'époque 91, non atteinte : arrêt à l'époque {complete['epochs_completed']}."
        add(f"Maximum 100 époques, patience 20. Aucun retournement des textes ; mosaïque à 0,5. {mosaic_note} La validation utilise la tête sans NMS destinée à l'export. Le test n'intervient dans aucun réglage.")
    add(protocol, "SmallFR")
    story.append(PageBreak())
    add("03 / Le seuil, la vitesse et l'incertitude", "H2FR")
    img("thresholds.png", 65*mm)
    add("Analyse complémentaire : le seuil de chaque modèle maximise le F1 de validation parmi 0,10 à 0,85, avec un pas de 0,025. Les résultats suivants sont ensuite mesurés sur le test figé. Le bilan principal conserve le seuil actuel de 0,45.")
    table(["Modèle", "Seuil valid.", "F1 test", "Manquées", "Fausses"], tuned, [.22,.19,.21,.19,.19])
    if calibration_note(s):
        add(calibration_note(s))
    add(uncertainty)
    add(f"CPU, ONNX FP32 : actuel {s['latency']['production']['median_ms']:.1f} ms, nouveau {s['latency']['candidate']['median_ms']:.1f} ms en médiane. Quatre threads, ordre alterné, chauffe puis 100 passages par modèle. Il s'agit du calcul du tenseur, sans décodage ni pré/post-traitement. Ce n'est pas une mesure de l'application navigateur.")
    story.append(PageBreak())
    calibration_path = run_dir / "calibration_examples.json"
    threshold_samples = read(calibration_path) if calibration_path.exists() else []
    if threshold_samples:
        add("04 / Examiner le compromis du seuil", "H2FR")
        add("Même modèle, mêmes pages. Les extraits sont choisis par une règle fixe après mesure : plus grand nombre de bulles récupérées, puis plus grand nombre de fausses détections ajoutées. Ils ne servent pas à choisir le seuil.")
        for sample in threshold_samples:
            add(sample["caption"])
            img(sample["image"], 75*mm)
        add("Bleu : annotations ; orange : seuil actuel 0,45 ; vert : seuil choisi sur la validation. Les extraits gardent le contexte autour du cadre concerné. Les nouvelles fausses détections doivent faire partie de notre revue.", "SmallFR")
        story.append(PageBreak())
    add("05 / Vérifier avec les pages", "H2FR")
    add("Exemples choisis après le test par une règle fixe : plus grand gain, plus grande régression, puis page correcte pour les deux. Ils ne servent à aucun réglage. Bleu : annotations ; orange : actuel ; vert : nouveau.", "SmallFR")
    for index, sample in enumerate(samples):
        if index:
            story.append(PageBreak())
            add("Vérifier avec les pages / suite", "H2FR")
        add(f"Page {sample['page_id']} - chapitre {sample['chapter']} - {sample['caption']}")
        img(sample["image"], 190*mm)
        if sample.get("detail_image"):
            img(sample["detail_image"], 48*mm)
        add("Cadres comparés à IoU 0,50, confiance 0,45. Les textes courts et les cadres serrés sont à examiner à pleine résolution dans le rapport HTML.", "SmallFR")
    story.append(PageBreak())
    add("06 / Reproduire et reprendre la discussion", "H2FR")
    add(verdict)
    add(nuance)
    add("Le candidat est livré localement en PyTorch et ONNX ; le modèle en service reste en place. Les pages et les métriques brutes restent disponibles pour examiner ensemble les cas discutables.")
    add("Limites de l'interprétation", "H2FR")
    for text in limitations:
        add(text, "SmallFR")
    add("Artefacts et preuves", "H2FR")
    for text in ("artifacts/onepiece_bubble_yolo26n.pt : meilleurs poids.", f"artifacts/onepiece_bubble_yolo26n.onnx : FP32, {resolution} × {resolution}, sortie [1, 300, 6], tête sans NMS, opset 12.", "dataset/manifest.json : pages, coordonnées, hashes et splits par chapitre.", "comparison.json et evaluation/ : métriques, seuils et prédictions figées par page.", "train/results.csv, args.yaml, logs, experiment.json, environment.txt : paramètres et versions exactes."):
        add(text)
    add(f"PyTorch {environment['torch']} ; CUDA {environment['cuda']} ; Ultralytics {environment['ultralytics']} ; {environment['gpu']}.")
    add("SHA-256 du nouvel ONNX", "SmallFR")
    add(s["candidate"]["model_sha256"], "SmallFR")
    add("Sources techniques", "H2FR")
    add("Référence actuelle : Remidesbois/poneglyph-readernet, révision d97d4cd2903a7ebe49276a5269c4f3b7df608be7, bubble_detector.onnx.", "SmallFR")
    for url in ("https://docs.ultralytics.com/models/yolo26/", "https://docs.ultralytics.com/guides/end2end-detection/", "https://docs.ultralytics.com/modes/val/"):
        add(url, "SmallFR")
    def decorate(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(colors.HexColor("#059669"))
        canvas.setLineWidth(2)
        canvas.line(18*mm, 282*mm, 192*mm, 282*mm)
        canvas.setFont("Report", 8)
        canvas.setFillColor(colors.HexColor("#64748b"))
        canvas.drawString(18*mm, 12*mm, "PONEGLYPH  /  ONE PIECE  /  YOLO26n  /  20.10.2026")
        canvas.drawRightString(192*mm, 12*mm, str(doc.page))
        canvas.restoreState()
    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=18*mm, rightMargin=18*mm, topMargin=23*mm, bottomMargin=20*mm, title="One Piece - Réentraînement YOLO26n - Bilan du 20 octobre 2026", author="Poneglyph")
    doc.build(story, onFirstPage=decorate, onLaterPages=decorate)
    print(f"Report: {run_dir / 'report.html'}\nPDF: {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--pdf", type=Path, required=True)
    args = parser.parse_args()
    build_report(args.run_dir, args.pdf)
