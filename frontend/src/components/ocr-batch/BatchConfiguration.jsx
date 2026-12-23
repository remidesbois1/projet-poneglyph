'use client';
import { useEffect, useState } from 'react';
import { getAdminHierarchy } from '@/lib/api';
import { DETECTION_DOWNLOAD_LABEL, OCR_MODELS } from '@/lib/ocrModels';
import s from './BatchFlow.module.css';

const DEFAULT=['lighton3BubbleWebgpu','suryaWebgpu','falconWebgpu','ppocrv6Line','poneglyphLocal'];
export default function BatchConfiguration({catalog,disabled,onCreate,activity,onCancel}) {
    const [chapters,setChapters]=useState([]),[chapter,setChapter]=useState(''),[keys,setKeys]=useState(DEFAULT);
    const [discovery,setDiscovery]=useState(['lighton3Webgpu']),[policy,setPolicy]=useState('supermajority'),[audit,setAudit]=useState(5),[error,setError]=useState('');
    const [ignoreCase,setIgnoreCase]=useState(true);
    useEffect(()=>{let active=true; getAdminHierarchy().then(({data})=>{if(active)setChapters(data.flatMap(t=>t.chapitres.map(c=>({...c,label:`Chapitre ${c.numero}${c.titre?` — ${c.titre}`:''} · tome ${t.numero}`}))));})
        .catch(()=>{if(active)setError('Liste des chapitres indisponible.');});return()=>{active=false;};},[]);
    const downloads=[`détecteur (${DETECTION_DOWNLOAD_LABEL})`,...[...keys,...discovery].filter(key=>OCR_MODELS[key]?.size).map(key=>`${OCR_MODELS[key].name} (${OCR_MODELS[key].size})`)].join(', ');
    const toggle=(key,list,set)=>set(list.includes(key)?list.filter(k=>k!==key):[...list,key]);
    return <section className={`${s.card} ${s.setup}`} aria-label="Nouvelle analyse">
        <h2 className={s.cardTitle}>Quel chapitre voulez-vous transcrire ?</h2>
        <p className={s.muted}>L’application lit les pages, compare les textes et vous présente les points à vérifier.</p>
        {error&&<p role="alert" className={s.inlineError}>{error}</p>}
        <label className={s.fieldLabel} htmlFor="ocr-chapter">Chapitre</label>
        <select id="ocr-chapter" className={s.select} value={chapter} onChange={e=>setChapter(e.target.value)} disabled={disabled}>
            <option value="">Choisir un chapitre…</option>{chapters.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <div className={s.launchInfo}><span aria-hidden="true">✦</span><span>Les modèles se chargent automatiquement. Vous n’aurez à intervenir que pour vérifier les résultats.</span></div>
        <button className={`${s.primary} ${s.wide}`} disabled={disabled||!chapter||!keys.length||!Number.isFinite(audit)||audit<0||audit>100||!catalog.length}
            onClick={()=>onCreate(Number(chapter),{voterKeys:keys,discoveryKeys:discovery,policy,auditRate:audit/100,ignoreCase})}>
            {disabled?'Préparation de l’analyse…':'Lancer l’analyse'} <span aria-hidden="true">→</span>
        </button>
        {disabled&&activity&&<p role="status" className={s.note}>{activity}</p>}
        {onCancel&&<button className={s.quiet} onClick={onCancel}>Annuler le lancement</button>}
        <p className={s.note}>Gardez l’application ouverte pendant l’analyse. Les modèles absents seront téléchargés une seule fois : {downloads}. Les pages déjà soumises seront ignorées.</p>
        <details className={s.details}><summary>Options avancées</summary><div className={s.advancedBody}>
            <p className={s.muted}>Par défaut : cinq lectures comparées, accord requis de 4 sur 5, puis contrôle humain d’un échantillon. Un accord ne garantit pas que le texte est correct.</p>
            <fieldset disabled={disabled}><legend>Modèles de lecture</legend><div className={s.modelGrid}>
                {catalog.filter(m=>m.task==='region-transcription').map(m=><label key={m.executionKey} className={s.model}>
                    <input type="checkbox" checked={keys.includes(m.executionKey)} disabled={!m.supported} onChange={()=>toggle(m.executionKey,keys,setKeys)}/>
                    <span>{m.label}<small>{m.runtime==='tauri'?'Sur cet ordinateur':m.runtime}{!m.supported&&` · ${m.unavailableReason}`}</small></span>
                </label>)}
            </div></fieldset>
            <fieldset disabled={disabled}><legend>Lecture de la page entière</legend>{catalog.filter(m=>m.task==='page-transcription-with-regions').map(m=><label key={m.executionKey} className={s.check}>
                <input type="checkbox" checked={discovery.includes(m.executionKey)} onChange={()=>toggle(m.executionKey,discovery,setDiscovery)}/>{m.label}
            </label>)}</fieldset>
            <div className={s.optionsRow}><label>Accord requis<select value={policy} onChange={e=>setPolicy(e.target.value)} disabled={disabled}>
                <option value="supermajority">4 sur 5 (unanimité sous 5)</option><option value="unanimous">Toutes les lectures</option><option value="review-only">Tout vérifier manuellement</option>
            </select></label><label>Contrôle aléatoire (%)<input type="number" min="0" max="100" disabled={disabled} value={audit} onChange={e=>setAudit(Number(e.target.value))}/></label></div>
            <label className={s.check}><input type="checkbox" checked={ignoreCase} disabled={disabled} onChange={e=>setIgnoreCase(e.target.checked)}/>Privilégier les majuscules</label>
            <p className={s.note}>Les différences de casse comptent comme un accord. La proposition contenant le plus de majuscules est conservée. À 0 %, aucun contrôle aléatoire n’est demandé.</p>
            <p className={s.note}>La détection des bulles et les suggestions d’ordre sont incluses. Les lectures manquantes restent signalées.</p>
        </div></details>
    </section>;
}
