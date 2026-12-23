"""Illustrated HTML/PDF report for the frozen YOLO26 n/s/m capacity study."""
from __future__ import annotations

import argparse
import html
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from experiment import read_history
from experiment_data import now, write_json

NAMES = {"production": "Actuel (n)", "yolo26n": "YOLO26n réentraîné", "yolo26s": "YOLO26s", "yolo26m": "YOLO26m"}
COLORS = {"production": "#64748b", "yolo26n": "#a78bfa", "yolo26s": "#0284c7", "yolo26m": "#059669"}


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def pct(value):
    return f"{100*value:.2f} %".replace(".", ",")


def number(value, decimals=1):
    return f"{value:.{decimals}f}".replace(".", ",")


def latency(summary, name):
    return summary["latency"][{"yolo26n": "candidate"}.get(name, name)]["median_ms"]


def conclusions(summary):
    models = summary["models"]
    production = models["production"]
    best_new = max(("yolo26s", "yolo26m"), key=lambda n: models[n]["validation"]["mAP50_95"])
    best_f1 = max(("yolo26s", "yolo26m"), key=lambda n: models[n]["validation"]["f1_50"])
    new, old = models[best_new]["validation"], production["validation"]
    gain = new["mAP50_95"] - old["mAP50_95"]
    if gain > .0002:
        headline = f"{NAMES[best_new]} progresse en localisation sur la validation."
    elif models[best_f1]["validation"]["f1_50"] > old["f1_50"] + .001:
        headline = "Un meilleur F1 de validation, sans gain sur la localisation."
    else:
        headline = "La capacité supplémentaire ne dépasse pas la référence en localisation sur la validation."
    if all(models[name]["calibrated_test"]["f1_50"] <= production["calibrated_test"]["f1_50"] and models[name]["test"]["mAP50_95"] <= production["test"]["mAP50_95"] for name in ("yolo26s", "yolo26m")):
        headline = "Aucun gain global démontré face au modèle actuel calibré."
    detail = f"Sur les 213 pages du test déjà observé, les seuils fixés en validation donnent un F1 de {pct(models['yolo26s']['calibrated_test']['f1_50'])} pour s, {pct(models['yolo26m']['calibrated_test']['f1_50'])} pour m et {pct(production['calibrated_test']['f1_50'])} pour l’actuel. Les incertitudes par chapitre restent larges."
    detail += f" Meilleur nouveau modèle sur la mAP50-95 de validation : {NAMES[best_new]} ({pct(new['mAP50_95'])}, contre {pct(old['mAP50_95'])} pour l’actuel)."
    f1 = models[best_f1]["validation"]
    detail += f" Au seuil commun de 0,45, le meilleur F1 des nouveaux modèles est celui de {NAMES[best_f1]} : {pct(f1['f1_50'])}, {f1['fn50']} zones manquées et {f1['fp50']} fausses détections, contre {old['fn50']} et {old['fp50']} pour l’actuel sur la validation."
    s, m = models["yolo26s"]["validation"], models["yolo26m"]["validation"]
    if m["mAP50_95"] > s["mAP50_95"] + .0002 and m["recall50"] >= s["recall50"] - .002 and m["f1_50"] >= s["f1_50"] - .001:
        teacher = "YOLO26m apporte un avantage de validation sur s tout en préservant le rappel et le F1 à 0,45. Il constitue un teacher à tester ; ces mesures ne prouvent pas encore que la distillation améliorera l’élève."
    elif m["mAP50_95"] > s["mAP50_95"] + .0002:
        teacher = "YOLO26m améliore la mAP50-95 de validation face à s, mais perd du rappel ou du F1 au-delà des garde-fous précédents. Son intérêt comme teacher doit être vérifié sur les erreurs, pas déduit de sa taille."
    else:
        teacher = "YOLO26m n’apporte pas de gain de localisation de validation suffisant face à s. Un teacher m n’a donc pas encore démontré son intérêt dans cette expérience."
    return headline, detail, teacher


def tables(summary):
    fixed, tuned, validation, training, costs = [], [], [], [], []
    for name, entry in summary["models"].items():
        m = entry["test"]
        fixed.append([NAMES[name], pct(m["mAP50_95"]), pct(m["f1_50"]), pct(m["f1_75"]), str(m["fn50"]), str(m["fp50"])])
        m = entry["calibrated_test"]
        tuned.append([NAMES[name], number(m["confidence"], 3), pct(m["f1_50"]), str(m["fn50"]), str(m["fp50"]), str(m["perfect_pages50"])])
        m = entry["validation"]
        validation.append([NAMES[name], pct(m["mAP50_95"]), pct(m["f1_50"]), str(m["fn50"]), str(m["fp50"]), number(m["selected_confidence"], 3)])
        artifact = summary["artifacts"][name]
        costs.append([NAMES[name], number(artifact["bytes"]/1e6, 2) + " Mo", number(latency(summary, name)) + " ms", number(latency(summary, name)/latency(summary, "production"), 2) + " ×"])
    for name, completion in summary["training"].items():
        directory = Path(completion["best_weights"]).parents[2]
        history = read_history(directory)
        best = max(history, key=lambda r: r["metrics/mAP50-95(B)"])
        training.append([NAMES[name], str(len(history)), str(int(best["epoch"])), number(completion["elapsed_seconds"]/60) + " min", number(completion.get("gpu_peak_allocated_mib", 0)/1024, 2) + " Gio"])
    return fixed, tuned, validation, training, costs


def charts(root, summary):
    assets = root / "assets"
    assets.mkdir(exist_ok=True)
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "axes.spines.top": False, "axes.spines.right": False, "axes.titleweight": "bold", "axes.labelcolor": "#334155", "text.color": "#0f172a", "figure.facecolor": "white", "savefig.facecolor": "white"})
    fig, axes = plt.subplots(1, 2, figsize=(11, 3.4), constrained_layout=True)
    source = Path(read(root / "dataset_provenance.json")["source_run"])
    for name, directory in (("yolo26n", source), ("yolo26s", root/"yolo26s"), ("yolo26m", root/"yolo26m")):
        history = read_history(directory)
        axes[0].plot([r["epoch"] for r in history], [100*r["metrics/mAP50-95(B)"] for r in history], color=COLORS[name], label=NAMES[name], lw=1.8)
        axes[1].plot([r["epoch"] for r in history], [r["val/box_loss"] for r in history], color=COLORS[name], label=NAMES[name], lw=1.8)
    axes[0].set(xlabel="Époque", ylabel="mAP50-95 native (%)", ylim=(50,100), title="Validation native : lots rectangulaires")
    axes[1].set(xlabel="Époque", ylabel="Perte de localisation", title="Localisation sur la validation")
    for ax in axes:
        ax.legend(fontsize=8)
        ax.grid(axis="y", alpha=.18)
    fig.savefig(assets / "scale_training.png", dpi=180)
    plt.close(fig)
    fig, axes = plt.subplots(1, 2, figsize=(11,3.2), constrained_layout=True)
    keys = list(summary["models"])
    x = np.arange(len(keys))
    for offset, label, metric in ((-.18,"Localisation mAP50-95","mAP50_95"),(.18,"F1 au seuil 0,45","f1_50")):
        values = [summary["models"][name]["test"][metric]*100 for name in keys]
        bars = axes[0].bar(x+offset, values, .34, label=label, color="#0284c7" if offset<0 else "#10b981")
        for bar,value in zip(bars,values):
            axes[0].text(bar.get_x()+bar.get_width()/2,value+.2,f"{value:.2f}",ha="center",fontsize=7)
    axes[0].set_xticks(x,["Actuel","n","s","m"])
    axes[0].set(ylim=(min(85,min(summary["models"][name]["test"]["mAP50_95"]*100 for name in keys)-2),102),ylabel="Score test (%) - axe resserré",title="Qualité sur les mêmes 213 pages")
    axes[0].legend(fontsize=8,loc="lower left")
    for name in keys:
        axes[1].scatter(latency(summary,name),summary["models"][name]["test"]["mAP50_95"]*100,s=90,color=COLORS[name])
        axes[1].annotate("Actuel" if name=="production" else name[4:],(latency(summary,name),summary["models"][name]["test"]["mAP50_95"]*100),xytext=(6,5),textcoords="offset points",fontsize=9)
    axes[1].set(xlabel="CPU ONNX médian (ms / page)",ylabel="mAP50-95 test (%)",title="Le coût de la capacité supplémentaire")
    axes[1].margins(x=.18,y=.2)
    for ax in axes:
        ax.grid(axis="y",alpha=.15)
    fig.savefig(assets / "scale_quality_cost.png",dpi=180)
    plt.close(fig)
    fig, ax = plt.subplots(figsize=(10.5,3),constrained_layout=True)
    for name,entry in summary["models"].items():
        sweep=entry["validation"]["validation_threshold_sweep"]
        ax.plot([p["confidence"] for p in sweep],[p["f1_50"]*100 for p in sweep],color=COLORS[name],label=NAMES[name],lw=2)
        selected=entry["validation"]["selected_confidence"]
        selected_row=next(r for r in sweep if r["confidence"]==selected)
        ax.scatter(selected,100*selected_row["f1_50"],color=COLORS[name],s=35)
    ax.axvline(.45,color="#cbd5e1",linestyle="--",label="Seuil actuel : 0,45")
    ax.set(xlabel="Seuil de confiance",ylabel="F1 validation (%)",title="Le seuil est fixé sur la validation uniquement")
    ax.legend(fontsize=8,ncol=3)
    ax.grid(axis="y",alpha=.15)
    fig.savefig(assets / "scale_thresholds.png",dpi=180)
    plt.close(fig)


def illustrated_cases(root, summary):
    manifest=read(root/"dataset/manifest.json")
    metadata={p["page_id"]:p for p in manifest["splits"]["test"]}
    pages={name:{p["page_id"]:p for p in read(root/f"evaluation/{name}_calibrated_test_pages.json")} for name in ("production","yolo26s","yolo26m")}
    records={name:{p["page_id"]:p for p in read(root/f"evaluation/{name}_test_predictions.json")["records"]} for name in pages}
    errors=lambda entry:entry["fn50"]+entry["fp50"]
    selected=[]
    for name in ("yolo26s","yolo26m"):
        ranking=sorted(metadata,key=lambda pid:(errors(pages["production"][pid])-errors(pages[name][pid]),pid))
        for pid,label in ((ranking[-1],"Cas le plus favorable"),(ranking[0],"Cas le moins favorable")):
            if pid not in [s[0] for s in selected]:
                selected.append((pid,f"{label} pour {NAMES[name]}"))
            else:
                index=next(i for i,item in enumerate(selected) if item[0]==pid)
                if selected[index][1].startswith(label):
                    selected[index]=(pid,f"{label} pour s et m")
    output=[]
    font=ImageFont.truetype("C:/Windows/Fonts/arial.ttf",27)
    small=ImageFont.truetype("C:/Windows/Fonts/arial.ttf",23)
    for index,(pid,label) in enumerate(selected,1):
        page=metadata[pid]
        image=Image.open(root/"dataset"/page["image"]).convert("RGB")
        focus=None
        missed_by_reference=set(pages["production"][pid]["missed_truth_indices"])
        for name in ("yolo26s","yolo26m"):
            extra_misses=set(pages[name][pid]["missed_truth_indices"])-missed_by_reference
            if extra_misses:
                focus=page["boxes"][min(extra_misses)]["xyxy"]
                break
        for name in ("yolo26s","yolo26m","production"):
            if focus is not None:
                break
            indices=pages[name][pid]["missed_truth_indices"]
            if indices:
                focus=page["boxes"][indices[0]]["xyxy"]
                break
            indices=pages[name][pid]["false_positive_indices"]
            if indices:
                focus=records[name][pid]["predictions"][indices[0]][:4]
                break
        if focus is None:
            focus=page["boxes"][0]["xyxy"] if page["boxes"] else [0,0,image.width,image.height]
        x1,y1,x2,y2=focus
        cx,cy=(x1+x2)/2,(y1+y2)/2
        w,h=max(x2-x1+140,240),max(y2-y1+140,240)
        region=(max(0,int(cx-w/2)),max(0,int(cy-h/2)),min(image.width,int(cx+w/2)),min(image.height,int(cy+h/2)))
        overview=Image.new("RGB",(2000,1050),"#f1f5f9")
        zoom=Image.new("RGB",(2000,530),"#f1f5f9")
        for column,name in enumerate(("truth","production","yolo26s","yolo26m")):
            view=image.copy()
            draw=ImageDraw.Draw(view)
            if name=="truth":
                boxes=[b["xyxy"] for b in page["boxes"]]
                title="Annotations humaines"
                sub=f"{len(boxes)} zones"
                color="#2563eb"
            else:
                confidence=summary["models"][name]["calibrated_test"]["confidence"]
                boxes=[p[:4] for p in records[name][pid]["predictions"] if p[4]>=confidence]
                title=NAMES[name]
                entry=pages[name][pid]
                sub=f"{entry['fn50']} manquée(s) / {entry['fp50']} fausse(s)"
                color=COLORS[name]
            for box in boxes:
                draw.rectangle(box,outline=color,width=3)
            thumbnail=ImageOps.contain(view,(470,940),Image.Resampling.LANCZOS)
            overview.paste(thumbnail,(column*500+(500-thumbnail.width)//2,100))
            crop=ImageOps.contain(view.crop(region),(470,420),Image.Resampling.LANCZOS)
            zoom.paste(crop,(column*500+(500-crop.width)//2,100+(420-crop.height)//2))
            for canvas in (overview,zoom):
                pen=ImageDraw.Draw(canvas)
                pen.text((column*500+15,15),title,font=font,fill="#0f172a")
                pen.text((column*500+15,55),sub,font=small,fill="#334155")
        full=f"scale_case_{index}.png"
        detail=f"scale_detail_{index}.png"
        overview.save(root/"assets"/full)
        zoom.save(root/"assets"/detail)
        output.append({"page_id":pid,"chapter":page["chapter_number"],"caption":label,"image":full,"detail_image":detail,"crop":list(region)})
    write_json(root/"examples.json",output)
    return output


def html_table(headers,rows):
    return '<div class="scroll"><table><thead><tr>'+''.join(f'<th>{html.escape(str(c))}</th>' for c in headers)+'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{html.escape(str(c))}</td>' for c in row)+'</tr>' for row in rows)+'</tbody></table></div>'


def build(root,pdf):
    root=Path(root).resolve()
    summary=read(root/"comparison.json")
    manifest=read(root/"dataset/manifest.json")
    headline,detail,teacher=conclusions(summary)
    fixed,tuned,validation,training,costs=tables(summary)
    charts(root,summary)
    samples=illustrated_cases(root,summary)
    limitations=[
        "Le test de 213 pages et 11 chapitres a déjà été observé dans les essais précédents. Cette comparaison est exploratoire ; une confirmation devra porter sur de nouveaux chapitres.",
        "Le split historique d’apprentissage du modèle actuel est inconnu : certaines pages d’évaluation ont pu lui être présentées auparavant.",
        "Les 935 pages d’apprentissage, 202 de validation et 213 de test sont identiques au premier essai. Aucun chevauchement d’ID, de chapitre ou de hash de pixels. Les annotations sont des zones de texte, parfois ambiguës pour les onomatopées.",
        "s et m utilisent un batch physique de 16 ; l’ancien nano utilisait 32. L’accumulation vise le même batch nominal de 64. Le nombre de mises à jour et les statistiques de normalisation peuvent néanmoins différer.",
        "Le meilleur checkpoint est choisi sur la validation native en lots rectangulaires, avec nms=False. L’évaluation ONNX emploie un carré 800 px, padding 128, arrondi des cadres et suppression des doublons à IoU 0,90. Elle ne reproduit pas parfaitement le redimensionnement de Chromium.",
        "Le temps mesuré est une inférence de tenseur CPU ONNX FP32 à 4 threads, 100 passages alternés après 10 chauffes. Il exclut décodage et pré/post-traitement et ne mesure pas le navigateur WASM.",
    ]
    sections=[]
    sections.append('<section><h2>Qualité au seuil actuel de 0,45</h2><p>mAP50-95 mesure la localisation sur plusieurs exigences de recouvrement. Le F1 à IoU 0,75 demande des cadres plus précis que le F1 à IoU 0,50. Les manquées et fausses détections ci-dessous sont comptées à IoU 0,50.</p><img src="assets/scale_quality_cost.png" alt="Scores et coût de calcul des quatre modèles">'+html_table(["Modèle","mAP50-95","F1 IoU 0,50","F1 IoU 0,75","Manquées","Fausses"],fixed)+'</section>')
    sections.append('<section><h2>Chaque seuil est choisi sur la validation</h2><p>Grille de 0,10 à 0,85 par pas de 0,025 ; maximum du F1 sur les seules 202 pages de validation, puis application au test sans modification des poids. Ce tableau compare des points de fonctionnement calibrés, distincts du seuil 0,45 du tableau précédent.</p><img src="assets/scale_thresholds.png" alt="F1 de validation selon le seuil">'+html_table(["Modèle","Seuil","F1 test","Manquées","Fausses","Pages parfaites / 213"],tuned)+'</section>')
    sections.append('<section><h2>Vitesse et poids des exports</h2>'+html_table(["Modèle","ONNX FP32","CPU médian","Rapport à l’actuel"],costs)+'<p class="note">'+html.escape(limitations[-1])+'</p></section>')
    sections.append('<section><h2>Deux entraînements comparables</h2><p>Départ des poids officiels COCO propres à chaque taille. AdamW à 0,002, précision mixte, 800 px, graine 42, 100 époques au maximum et patience 20. Mosaïque 0,5 ; translations 0,1 et échelle 0,25 ; aucun miroir ni rotation des textes. La mosaïque est désactivée pour les dix dernières époques prévues ; un arrêt anticipé peut précéder cette phase. Aucun renforcement des pages difficiles ni teacher dans cette étape.</p><img src="assets/scale_training.png" alt="Courbes d’entraînement et de validation">'+html_table(["Modèle","Époques","Meilleure époque native","Durée","Pic GPU alloué"],training)+'<p>Les deux entraînements se succèdent. Un plafond de 75 % de la VRAM s’applique à leur allocateur CUDA ; les checkpoints permettent une reprise.</p></section>')
    sections.append('<section><h2>Validation et intérêt d’un teacher</h2>'+html_table(["Modèle","mAP50-95","F1 à 0,45","Manquées","Fausses","Seuil retenu"],validation)+'<p>'+html.escape(teacher)+'</p><p>Garde-fous d’analyse repris des essais précédents : gain de mAP50-95 &gt; 0,02 point, baisse de F1 ≤ 0,10 point et baisse de rappel ≤ 0,20 point. Aucune distillation n’a encore été exécutée.</p><p>Décision proposée : conserver les poids actuels pour la revue. s améliore le nano réentraîné, mais son avantage de validation ne devient pas un gain global établi sur le test. m n’apporte pas ici une meilleure base pour la distillation. Le seuil 0,15 du modèle actuel reste une proposition ; l’application utilise toujours sa configuration précédente.</p></section>')
    figures=''.join('<figure><h3>'+html.escape(s['caption'])+f" · page {s['page_id']}, chapitre {s['chapter']}</h3>"+f'<img src="assets/{s["image"]}" alt="Page comparée sur les trois modèles"><img src="assets/{s["detail_image"]}" alt="Zoom de la région difficile"><figcaption>Seuil propre à chaque modèle, fixé sur la validation. Les comptes de manquées et fausses détections concernent toute la page. Sélection après évaluation par le plus grand gain ou la plus grande régression en nombre d’erreurs face à l’actuel ; ces exemples ne servent pas à l’apprentissage.</figcaption></figure>' for s in samples)
    sections.append('<section><h2>Regarder les cas difficiles</h2>'+figures+'</section>')
    intervals=[]
    for name in ("yolo26n","yolo26s","yolo26m"):
        low,high=summary['models'][name]['uncertainty_calibrated_vs_production']['delta_f1_50_95ci']
        intervals.append(f"{NAMES[name]} face à l’actuel calibré : intervalle à 95 % de l’écart de F1 [{number(low*100,3)} ; {number(high*100,3)}] points, bootstrap apparié de 5 000 tirages par chapitre.")
    sections.append('<section><h2>Incertitude et limites</h2>'+''.join('<p>'+html.escape(t)+'</p>' for t in intervals+limitations)+'</section>')
    proofs=[]
    for name in ("yolo26s","yolo26m"):
        directory=root/name
        environment=read(directory/"experiment.json")
        artifact=summary['artifacts'][name]
        parity=read(directory/"export_parity.json") if (directory/"export_parity.json").exists() else None
        proofs.append(f"{NAMES[name]} : PyTorch {environment['torch']}, CUDA {environment['cuda']}, Ultralytics {environment['ultralytics']}. ONNX SHA-256 : {artifact['sha256']}. Parité PyTorch/ONNX : {'vérifiée sur 3 pages de validation' if parity and parity.get('passed') else 'à vérifier'}. Poids .pt et .onnx conservés dans {name}/artifacts/.")
    sections.append('<section><h2>Preuves et suite</h2>'+''.join('<p class="proof">'+html.escape(p)+'</p>' for p in proofs)+'<p>Les données et résultats bruts sont conservés localement : manifeste avec hashes, configurations, journaux, checkpoints, prédictions par page, seuils et comparaison structurée. Les modèles en service restent en place pour la revue.</p><p><a href="https://docs.ultralytics.com/models/yolo26/">Documentation YOLO26</a> · <a href="https://docs.ultralytics.com/guides/knowledge-distillation/">Distillation Ultralytics</a> · <a href="http://127.0.0.1:8773/report.html">Rapport précédent</a></p></section>')
    total_epochs=sum(c['epochs_completed'] for c in summary['training'].values())
    total_minutes=sum(c['elapsed_seconds'] for c in summary['training'].values())/60
    report='''<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>One Piece · YOLO26s et m · bilan</title><style>body{margin:0;background:#eef2f7;color:#172334;font:16px 'Segoe UI',sans-serif;line-height:1.7}header{background:#0b1729;color:white;padding:64px max(24px,calc((100vw - 1120px)/2))}header p{color:#bacce1;max-width:950px}h1{font-size:clamp(34px,5vw,60px);line-height:1.1;letter-spacing:-1.8px;max-width:1000px}h2{font-size:27px;line-height:1.25;color:#0f2945}h3{font-size:19px}main{max-width:1120px;margin:30px auto;padding:0 20px}section{padding:30px;background:white;border:1px solid #dbe4ee;border-radius:20px;margin:24px 0}img{width:100%;height:auto;border-radius:8px}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px;line-height:1.5}th,td{text-align:left;padding:13px 10px;border-bottom:1px solid #dbe4ee}th{background:#edf3f9}tr:nth-child(even){background:#f8fafc}figure{margin:24px 0 42px}figcaption,.note{font-size:13px;color:#607089}.proof{overflow-wrap:anywhere;font-size:13px}a{color:#0369a1}small{letter-spacing:1.5px;color:#7dd3fc}@media(max-width:640px){section{padding:20px}th,td{padding:9px 7px}}</style>'''
    report+=f'<header><small>PONEGLYPH / ONE PIECE / ÉTUDE DE CAPACITÉ</small><h1>YOLO26s et YOLO26m.<br>Ce que la taille apporte.</h1><p><strong>{html.escape(headline)}</strong></p><p>{html.escape(detail)}</p><p>{total_epochs} époques · {number(total_minutes)} minutes d’entraînement · 213 pages et 1 859 zones sur le test</p></header><main>'+''.join(sections)+'</main></html>'
    (root/"report.html").write_text(report,encoding="utf-8")
    create_pdf(pdf,root,summary,headline,detail,teacher,(fixed,tuned,validation,training,costs),samples,intervals,limitations,proofs)
    write_json(root/"report_complete.json",{"completed_at":now(),"pdf":str(Path(pdf).resolve()),"examples":len(samples)})
    print(f"Report: {root/'report.html'}\nPDF: {Path(pdf).resolve()}")


def create_pdf(path,root,summary,headline,detail,teacher,rows,samples,intervals,limitations,proofs):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet,ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import SimpleDocTemplate,Paragraph,Spacer,Table,TableStyle,Image as RLImage,PageBreak
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    for name,file in (("Report","arial.ttf"),("ReportBold","arialbd.ttf")):
        pdfmetrics.registerFont(TTFont(name,"C:/Windows/Fonts/"+file))
    styles=getSampleStyleSheet()
    styles.add(ParagraphStyle(name="BodyFR",fontName="Report",fontSize=9,leading=12.5,textColor=colors.HexColor("#334155"),spaceAfter=8))
    styles.add(ParagraphStyle(name="TitleFR",fontName="ReportBold",fontSize=27,leading=31,textColor=colors.HexColor("#0f2945"),spaceAfter=16))
    styles.add(ParagraphStyle(name="H2FR",fontName="ReportBold",fontSize=17,leading=21,textColor=colors.HexColor("#0f2945"),spaceAfter=12))
    styles.add(ParagraphStyle(name="SmallFR",fontName="Report",fontSize=7.6,leading=10.5,textColor=colors.HexColor("#64748b"),spaceAfter=7))
    width=174*mm
    story=[]
    def p(text,style="BodyFR"):
        text=str(text).replace("–","-").replace("—","-").replace("‑","-")
        return Paragraph(html.escape(text),styles[style])
    def add(text,style="BodyFR"):
        story.append(p(text,style))
    def img(file,maxheight):
        image=root/"assets"/file
        with Image.open(image) as im:
            w,h=im.size
        scale=min(width/w,maxheight/h)
        story.append(RLImage(str(image),width=w*scale,height=h*scale))
        story.append(Spacer(1,3*mm))
    def table(headers,values,widths):
        data=[[p(c,"SmallFR") for c in headers]]+[[p(c,"SmallFR") for c in row] for row in values]
        t=Table(data,colWidths=[w*width for w in widths],repeatRows=1,hAlign="LEFT")
        t.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#e2e8f0")),("ROWBACKGROUNDS",(0,1),(-1,-1),[colors.white,colors.HexColor("#f8fafc")]),("LINEBELOW",(0,0),(-1,-1),.4,colors.HexColor("#dbe3ed")),("VALIGN",(0,0),(-1,-1),"TOP"),("LEFTPADDING",(0,0),(-1,-1),6),("RIGHTPADDING",(0,0),(-1,-1),6),("TOPPADDING",(0,0),(-1,-1),6),("BOTTOMPADDING",(0,0),(-1,-1),5)]))
        story.append(t)
        story.append(Spacer(1,4*mm))
    fixed,tuned,validation,training,costs=rows
    add("PONEGLYPH / ONE PIECE / ÉTUDE DE CAPACITÉ","SmallFR")
    add("YOLO26s et YOLO26m.\nCe que la taille apporte.","TitleFR")
    add(headline)
    add(detail)
    add("Test exploratoire : 213 pages, 1 859 zones, 11 chapitres. Seuil fixe : 0,45.","SmallFR")
    img("scale_quality_cost.png",67*mm)
    table(["Modèle","mAP50-95","F1 IoU 0,50","F1 IoU 0,75","Manquées","Fausses"],fixed,[.26,.16,.16,.16,.13,.13])
    add("mAP50-95 décrit la précision des cadres sur plusieurs exigences de recouvrement. Manquées et fausses détections sont comptées à IoU 0,50.","SmallFR")
    add("Aucun modèle publié ou déployé. Les exports sont conservés localement pour notre revue.","SmallFR")
    story.append(PageBreak())
    add("Même snapshot, deux capacités","H2FR")
    add("935 pages d’apprentissage, 202 de validation, 213 de test. Les 1 350 pages et 11 150 annotations validées sont identiques au premier essai ; chapitres séparés, graine 42, pages négatives incluses.")
    add("Poids officiels COCO propres à chaque taille, 800 pixels, batch 16 et nominal 64, AdamW à 0,002, précision mixte, 100 époques au maximum, patience 20. Aucun miroir des textes. Mosaïque 0,5, fermée sur les dix dernières époques prévues ; un arrêt anticipé peut précéder cette phase. Translation 0,1, échelle 0,25 ; pas de minage ni distillation.")
    img("scale_training.png",72*mm)
    table(["Modèle","Époques","Meilleure époque native","Durée","Pic GPU alloué"],training,[.23,.14,.23,.19,.21])
    add("Les entraînements se succèdent. L’allocateur de chaque processus est plafonné à 75 % de la VRAM. Le pic alloué ne comprend pas toute la mémoire du bureau et du pilote.","SmallFR")
    add("La courbe de n provient du premier essai, avec un batch physique de 32. Les courbes natives utilisent des lots rectangulaires ; le tableau principal emploie des exports carrés ONNX.","SmallFR")
    story.append(PageBreak())
    add("Le seuil et le coût de calcul","H2FR")
    add("Chaque seuil maximise le F1 sur la validation uniquement, dans une grille de 0,10 à 0,85 par pas de 0,025. Les poids et seuils sont figés avant l’évaluation du test.")
    img("scale_thresholds.png",55*mm)
    table(["Modèle","Seuil","F1 test","Manquées","Fausses","Pages parfaites / 213"],tuned,[.26,.12,.16,.13,.12,.21])
    table(["Modèle","ONNX FP32","CPU médian","Rapport à l’actuel"],costs,[.29,.23,.23,.25])
    add(limitations[-1],"SmallFR")
    story.append(PageBreak())
    add("Un teacher doit prouver son avantage","H2FR")
    table(["Modèle","mAP50-95 val.","F1 à 0,45","Manquées","Fausses","Seuil retenu"],validation,[.26,.17,.16,.13,.12,.16])
    add(teacher)
    add("Garde-fous d’analyse repris des essais précédents : gain de mAP50-95 supérieur à 0,02 point, perte de F1 limitée à 0,10 point et de rappel à 0,20 point, au seuil 0,45. Aucune distillation n’a encore été exécutée.")
    add("Décision proposée : conserver les poids actuels pour la revue. s améliore le nano réentraîné, sans gain global établi sur le test face à l’actuel calibré. m n’apporte pas ici une meilleure base pour la distillation. Le seuil 0,15 de l’actuel reste une proposition ; l’application conserve sa configuration précédente.")
    add("Écarts et incertitude","H2FR")
    for text in intervals:
        add(text)
    add("Ces intervalles décrivent le F1 au seuil propre à chaque modèle. Ils ne mesurent pas l’incertitude de la mAP50-95 et ne rendent pas le test à nouveau aveugle.","SmallFR")
    story.append(PageBreak())
    for sample in samples:
        add(sample['caption'],"H2FR")
        add(f"Page {sample['page_id']}, chapitre {sample['chapter']}. Annotations humaines, actuel, s et m ; chaque seuil est fixé sur la validation.","SmallFR")
        img(sample['image'],113*mm)
        img(sample['detail_image'],50*mm)
        add("Les comptes portent sur la page entière. Exemple choisi après évaluation par son gain ou sa régression en nombre d’erreurs face à l’actuel ; il ne sert ni à l’apprentissage ni au choix du checkpoint.","SmallFR")
        story.append(PageBreak())
    add("Limites, preuves et reproduction","H2FR")
    for text in limitations:
        add(text)
    for text in proofs:
        add(text,"SmallFR")
    add("Sources techniques : docs.ultralytics.com/models/yolo26/ ; docs.ultralytics.com/guides/knowledge-distillation/.","SmallFR")
    add("Résultats locaux : comparison.json, evaluation/, dataset/manifest.json, configurations, logs et checkpoints de chaque modèle. Le modèle en service reste en place pour notre revue.","SmallFR")
    def decorate(canvas,doc):
        canvas.setStrokeColor(colors.HexColor("#dbe3ed"))
        canvas.line(18*mm,15*mm,192*mm,15*mm)
        canvas.setFont("Report",8)
        canvas.setFillColor(colors.HexColor("#64748b"))
        canvas.drawString(18*mm,10*mm,"PONEGLYPH / ONE PIECE / YOLO26 s et m")
        canvas.drawRightString(192*mm,10*mm,str(doc.page))
    SimpleDocTemplate(str(path),pagesize=A4,leftMargin=18*mm,rightMargin=18*mm,topMargin=18*mm,bottomMargin=21*mm,title="One Piece - YOLO26s et YOLO26m",author="Poneglyph").build(story,onFirstPage=decorate,onLaterPages=decorate)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--run-dir",type=Path,required=True)
    parser.add_argument("--pdf",type=Path,required=True)
    args=parser.parse_args()
    build(args.run_dir,args.pdf)
