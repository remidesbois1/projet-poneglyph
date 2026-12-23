'use client';
import { useEffect, useRef, useState } from 'react';
import { alignedDiff } from '@poneglyph/shared/ocr-batch';
import { outcomeLabel } from './labels';
import s from './BatchFlow.module.css';

export function AlignedTextDiff({before,after,characters=false}) {
    return <span className="whitespace-pre-wrap">{alignedDiff(before,after,characters).map((part,i)=>part.type==='equal'?<span key={i}>{part.text}</span>:
        part.type==='insert'?<ins key={i} className="bg-emerald-500/15" aria-label={`Ajout : ${part.text}`}>+{part.text}</ins>:
            <del key={i} className="bg-red-500/15" aria-label={`Retrait : ${part.text}`}>−{part.text}</del>)}</span>;
}
export default function BatchRegionReview({region,predictions,tasks,command,onPrevious,onNext,disabled}) {
    const [selected,setSelected]=useState(()=>Math.max(0,region.vote.groups.findIndex(c=>c.text===region.decision?.text))),[editing,setEditing]=useState(!region.vote.groups.length||region.effectiveDecision.kind==='corrected');
    const [text,setText]=useState(region.decision?.text||region.vote.winner?.text||''),[reason,setReason]=useState('Décor sans texte'),[rejecting,setRejecting]=useState(false);
    const [ack,setAck]=useState(false),edit=useRef(null);
    const incomplete=Boolean(region.vote.missing.length||region.vote.failures.length||region.vote.abstentions.length);
    const review=async(kind,value)=>{
        const result=await command({type:'review',regionId:region.id,revision:region.revision,kind,
            ...(value!==undefined?{text:value}:{}),...(kind==='rejected'?{reason}:{}),acknowledgeIncomplete:ack});
        if(result!==null)onNext?.();
    };
    const confirm=()=>review(editing?'corrected':'confirmed',editing?text:region.vote.groups[selected]?.text);
    useEffect(()=>{
        const handler=e=>{
            if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.target.closest?.('input,textarea,select,button,[contenteditable="true"]')||disabled)return;
            const n=Number(e.key);
            if(n>=1&&n<=9&&region.vote.groups[n-1]){e.preventDefault();setSelected(n-1);setText(region.vote.groups[n-1].text);setEditing(false);}
            else if(e.key==='Enter'&&(!incomplete||ack)&&(editing?text.trim():region.vote.groups[selected])){e.preventDefault();void confirm();}
            else if(e.key==='e'){e.preventDefault();setEditing(true);setTimeout(()=>edit.current?.focus(),0);}
            else if(e.key==='ArrowRight'){e.preventDefault();onNext?.();}
            else if(e.key==='ArrowLeft'){e.preventDefault();onPrevious?.();}
            else if(e.key==='d'){e.preventDefault();void review('deferred');}
            else if(e.key==='z'&&region.historyCursor>=0){e.preventDefault();command({type:'undo',regionId:region.id});}
        };window.addEventListener('keydown',handler);return()=>window.removeEventListener('keydown',handler);
    });
    return <section aria-label="Révision de la transcription" className={s.reviewCard}>
        {region.audit?<p className={s.auditHint}><strong>Contrôle rapide</strong><br/>Les modèles étaient d’accord. Vérifiez quand même le texte sur l’image : ce contrôle aide à repérer les erreurs communes.</p>:
            <p className={s.hint}>Comparez avec l’image et choisissez la bonne lecture. Vous pouvez aussi corriger le texte.</p>}
        {!!region.flags.length&&<p className={s.auditHint}>Ce cadre ou son ordre demande aussi une vérification dans l’étape « Pages ».</p>}
        <div role="radiogroup" aria-label="Lectures proposées">{region.vote.groups.map((candidate,index)=><button type="button" role="radio"
            aria-checked={!editing&&selected===index} aria-label={`Lecture ${index+1} · ${candidate.count}/${region.vote.n} : ${candidate.text}`}
            key={candidate.key} className={`${s.candidate} ${!editing&&selected===index?s.candidateSelected:''}`} disabled={disabled}
            onClick={()=>{setSelected(index);setEditing(false);setText(candidate.text);}}>
            <span className={s.candidateTop}><span>Lecture {index+1} · {candidate.count}/{region.vote.n} modèles</span><span className={s.candidateMark}>{!editing&&selected===index?'✓':''}</span></span>
            <span className={s.candidateText}>{candidate.text}</span>
        </button>)}</div>
        {editing?<label className={s.fieldLabel}>Transcription littérale corrigée<textarea ref={edit} className={s.editArea} value={text} onChange={e=>setText(e.target.value)} disabled={disabled}/></label>:
            <button className={s.quiet} disabled={disabled} onClick={()=>{setEditing(true);setTimeout(()=>edit.current?.focus(),0);}}>✎ Modifier le texte</button>}
        {incomplete&&<label className={s.check}><input type="checkbox" checked={ack} disabled={disabled} onChange={e=>setAck(e.target.checked)}/>
            Certaines lectures manquent. J’ai vérifié le texte sur l’image et je confirme mon choix malgré cela.</label>}
        <div className={s.reviewActions}><button className={s.primary} disabled={disabled||(incomplete&&!ack)||(editing?!text.trim():!region.vote.groups[selected])} onClick={confirm}>
            {editing?'Enregistrer et continuer':'Valider et continuer'} <span aria-hidden="true">→</span></button>
            <button className={s.secondary} disabled={disabled} onClick={()=>review('deferred')}>Passer pour l’instant</button></div>
        <button className={`${s.quiet} ${s.danger}`} disabled={disabled} onClick={()=>setRejecting(!rejecting)}>Supprimer ce cadre · pas de texte</button>
        {rejecting&&<div className={s.alert}><p>Ce cadre sera écarté de la page. Vous pourrez annuler cette décision avant l’envoi.</p>
            <label>Motif du rejet<input className={s.smallInput} value={reason} disabled={disabled} onChange={e=>setReason(e.target.value)}/></label>
            <div className={s.actions}><button className={s.secondary} disabled={disabled||reason.trim().length<3} onClick={()=>review('rejected')}>Ce cadre ne contient pas de texte</button>
                <button className={s.quiet} onClick={()=>setRejecting(false)}>Conserver le cadre</button></div></div>}
        <p className={s.note}>1–9 choisir · Entrée valider · E modifier · ← → naviguer</p>
        <details className={s.details}><summary>Autres actions</summary><div className={s.advancedBody}>
            <div className={s.actions}><button className={s.secondary} disabled={disabled||region.historyCursor<0} onClick={()=>command({type:'undo',regionId:region.id})}>Annuler la décision</button>
                <button className={s.secondary} disabled={disabled||region.historyCursor+1>=region.history.length} onClick={()=>command({type:'redo',regionId:region.id})}>Rétablir</button></div>
        </div></details>
        <details className={s.details}><summary>Comparer les différences et voir les détails</summary><div className={s.technical}>
            <p>Décision : {region.effectiveDecision.kind} · version {region.revision} · {region.vote.successful} réponses · {region.vote.failures.length} échecs · {region.vote.abstentions.length} lectures vides</p>
            {region.vote.groups.map((candidate,index)=><article key={candidate.key}><p>Lecture {index+1} · modèles : {candidate.supporters.join(', ')} · familles : {candidate.lineages.join(', ')}</p>
                {index>0&&<AlignedTextDiff before={region.vote.groups[0].text} after={candidate.text}/>}
                {predictions.filter(p=>candidate.predictionIds.includes(p.id)).map(p=><div key={p.id}><p>{p.executionKey} · {p.runtime} · {p.artifactRevision.slice(0,12)}</p>
                    <pre>{p.rawResponse??'Sortie brute indisponible.'}</pre></div>)}</article>)}
            {tasks.map(t=><div key={t.id}><p>{t.model.label||t.model.executionKey} · tentative {t.attempt} · {outcomeLabel(t.outcome)}</p>
                {predictions.filter(p=>p.taskId===t.id&&p.error).map(p=><p key={p.id}>{p.error.message}</p>)}
                <button className={s.secondary} disabled={disabled||t.status!=='finished'||t.obsolete} onClick={()=>command({type:'retry',taskId:t.id})}>Relancer ce modèle</button></div>)}
        </div></details>
    </section>;
}
