'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ScanText, Check, ArrowRight, Pause, Play } from 'lucide-react';
import { useOcrBatch, batchError } from '@/hooks/useOcrBatch';
import BatchConfiguration from './ocr-batch/BatchConfiguration';
import BatchWorkspace from './ocr-batch/BatchWorkspace';
import { pageProgress } from './ocr-batch/workflow';
import s from './ocr-batch/BatchFlow.module.css';

export default function BatchOcrManager() {
    const batch=useOcrBatch(), {mangaSlug}=useParams();
    const [pending,setPending]=useState(0),[confirmCancel,setConfirmCancel]=useState(false);
    const mainRef=useRef(null);
    const toTop=()=>mainRef.current?.scrollIntoView?.({block:'start'});
    const act=async operation=>{
        setPending(n=>n+1);batch.setError('');
        try { return await operation(); } catch(error) { batch.setError(batchError(error));return null; }
        finally {setPending(n=>n-1);}
    };
    const state=batch.state,cancelled=state?.job.status==='cancelled';
    const step=!state?0:state.job.auditFrozen||cancelled?2:1;
    const job=batch.jobs.find(j=>j.id===state?.job.id);
    const title=job?`Chapitre ${job.chapterNumber??job.chapter_id}${job.chapterTitle?` — ${job.chapterTitle}`:''}`:'Analyse du chapitre';
    const progress=state?pageProgress(state):null;
    const activeTasks=state?.tasks.filter(t=>!t.obsolete&&t.status==='running')||[];
    const activeModels=new Set(activeTasks.map(t=>t.model.executionKey)).size;
    const activePages=new Set(activeTasks.map(t=>t.pageId)).size;
    const start=async(id,config)=>{const next=await act(()=>batch.create(id,config));if(next){toTop();void batch.run();}};
    const recent=batch.jobs.filter(j=>j.status!=='cancelled');
    const history=batch.jobs.filter(j=>j.status==='cancelled');
    const jobRow=j=><div className={s.recentItem} key={j.id}><div><strong>Chapitre {j.chapterNumber??j.chapter_id}{j.chapterTitle?` — ${j.chapterTitle}`:''}</strong>
        <span>{j.status==='cancelled'?'Annulée':j.status==='paused'?'En pause · progression enregistrée':'Analyse enregistrée'} · {new Date(j.created_at).toLocaleDateString('fr-FR')}</span></div>
        <button className={s.secondary} disabled={pending>0} onClick={()=>act(async()=>{await batch.open(j.id);toTop();})}>{j.status==='cancelled'?'Consulter':'Ouvrir'} <ArrowRight size={13}/></button></div>;
    return <main ref={mainRef} className={`${s.shell} ${state?s.activeShell:''}`}>
        {state?<button className={s.back} disabled={batch.running||pending>0} onClick={batch.dismiss}>← Tous les chapitres</button>:
            <Link href={`/${mangaSlug}/admin`} className={s.back}>← Administration</Link>}
        <header className={s.heading}><div><p className={s.eyebrow}>Transcription assistée</p><h1 className={s.title}>{state?title:'Transcrire un chapitre'}</h1>
            <p className={s.subtitle}>{!state?'Choisissez un chapitre. Nous préparons les textes, vous gardez le dernier mot.':
                step===1?'L’analyse avance toute seule. Vous pouvez la mettre en pause et revenir plus tard.':'Vérifiez les textes, puis les pages, avant l’envoi en modération.'}</p></div></header>
        {step!==2&&<ol className={s.steps} aria-label="Étapes de la transcription">{['Chapitre','Analyse','Vérification'].map((label,i)=><li key={label}
            className={`${s.step} ${step===i?s.activeStep:i<step?s.completeStep:''}`} aria-current={step===i?'step':undefined}>
            <span className={s.stepNumber}>{i<step?<Check size={12}/>:i+1}</span>{label}</li>)}</ol>}
        {batch.error&&<div role="alert" className={s.alert}>{batch.error}</div>}
        {!state?<><BatchConfiguration catalog={batch.catalog} disabled={pending>0} activity={batch.activity} onCreate={start} onCancel={batch.preparing?batch.cancelPreparation:undefined}/>
            {!!recent.length&&<section className={s.recent} aria-label="Analyses enregistrées"><h2 className={s.muted}>Reprendre une analyse</h2>{recent.map(jobRow)}</section>}
            {!!history.length&&<details className={`${s.recent} ${s.details}`}><summary>Historique · {history.length} analyse{history.length>1?'s':''} annulée{history.length>1?'s':''}</summary>{history.map(jobRow)}</details>}
        </>:step===1?<section className={`${s.card} ${s.analysis}`} aria-label="Progression de l’analyse">
            <div className={s.orb}><ScanText size={30} className={batch.running?s.spin:''}/></div>
            <h2 className={s.analysisTitle}>{state.inferenceSettled?'L’analyse est terminée':batch.running?'Lecture du chapitre':'Analyse en pause'}</h2>
            <p className={s.muted}>{state.inferenceSettled?'Les textes ont été comparés. Passons aux points qui demandent votre attention.':
                batch.running?'Nous repérons les textes et comparons les différentes lectures.':'Votre progression est enregistrée. Reprenez quand vous le souhaitez.'}</p>
            <div className={s.progressTrack} role="progressbar" aria-label="Pages analysées" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
                <div className={s.progressFill} style={{width:`${state.inferenceSettled?100:progress.percent}%`}}/></div>
            <div className={s.progressCaption}><span>{progress.done} / {progress.total} pages analysées</span><span>{state.inferenceSettled?100:progress.percent} %</span></div>
            <div className={s.actions}>{state.inferenceSettled?<button className={s.primary} disabled={batch.running||pending>0}
                onClick={()=>act(()=>batch.command({type:'freeze-audit'}))}>Vérifier les résultats <ArrowRight size={15}/></button>:
                batch.running?<button className={s.secondary} disabled={pending>0} onClick={()=>act(()=>batch.stop())}><Pause size={14}/>Mettre en pause</button>:
                    <button className={s.primary} disabled={pending>0} onClick={()=>void batch.run()}><Play size={14}/>Reprendre l’analyse</button>}
            </div>
            {batch.running&&<p role="status" className={s.phaseHint}>{pending?'Arrêt en cours…':batch.activity.startsWith('Chargement')?'Chargement des modèles…':'Lecture et comparaison des textes…'}</p>}
            {batch.running&&activeTasks.length>0&&<div className={s.parallel} aria-label="Lectures en cours">
                <p>{activeModels} modèle{activeModels>1?'s':''} · {activePages} page{activePages>1?'s':''} en cours{activeTasks.length>1?' en parallèle':''}</p>
                <ul>{activeTasks.map(t=><li key={t.id}><span className={s.liveDot}/><span>{t.model.label||t.model.executionKey}</span><strong>Page {state.pages.find(p=>p.id===t.pageId)?.number}</strong></li>)}</ul>
            </div>}
            <p className={s.analysisContext}>{state.summary.excludedPages>0&&<><strong>{state.summary.excludedPages} pages déjà soumises</strong> ignorées. </>}Aucun texte n’est envoyé sans votre vérification.</p>
            <details className={`${s.details} ${s.compactDetails}`}><summary>Détails de l’analyse</summary><p>{batch.activity}</p>
                <p>{state.tasks.filter(t=>!t.obsolete&&t.status==='finished').length} tâches terminées · {state.summary.inferenceFailed} échecs · {state.job.config.voters.length} modèles de lecture</p></details>
            <button className={`${s.quiet} ${s.danger}`} disabled={pending>0} onClick={()=>setConfirmCancel(true)}>Annuler cette analyse</button>
        </section>:<><div className={s.itemBar}><span>{cancelled?'Analyse annulée · consultation seule':state.job.config.auditRate===0?'Contrôle aléatoire désactivé · les désaccords restent à vérifier.':'Les accords automatiques font aussi l’objet d’un contrôle aléatoire.'}</span>
            {!cancelled&&<button className={`${s.quiet} ${s.danger}`} onClick={()=>setConfirmCancel(true)}>Annuler l’analyse</button>}</div>
            <BatchWorkspace key={state.job.id} state={state} disabled={cancelled||pending>0} command={cmd=>act(()=>batch.command(cmd))}
                apply={id=>act(()=>batch.apply(id))} applyAll={()=>act(()=>batch.applyAll())}
                approve={key=>act(()=>batch.approve(key))} activity={pending?batch.activity:''} mangaSlug={mangaSlug}/></>}
        {confirmCancel&&<div className={s.dialog}><section role="alertdialog" aria-modal="true" aria-labelledby="cancel-title" className={s.dialogCard}>
            <h2 id="cancel-title">Annuler cette analyse ?</h2><p>La progression restera consultable dans l’historique. Cette analyse ne pourra plus envoyer de pages en modération.</p>
            <div className={s.actions}><button className={`${s.secondary} ${s.danger}`} disabled={pending>0} onClick={()=>act(async()=>{await batch.stop(true);setConfirmCancel(false);batch.dismiss();})}>Confirmer l’annulation</button>
                <button className={s.primary} disabled={pending>0} onClick={()=>setConfirmCancel(false)}>Continuer l’analyse</button></div>
        </section></div>}
    </main>;
}
