'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ChevronLeft, ChevronRight } from 'lucide-react';
import { applyPreconditions } from '@poneglyph/shared/ocr-batch';
import BatchRegionReview from './BatchRegionReview';
import BatchPageView,{CoverageReview,GeometryEditor,PageOverlay,useBatchImage,DiscoveryEvidence} from './BatchPageView';
import { reviewItems, pageBlocker } from './workflow';
import s from './BatchFlow.module.css';
const SUMMARY={automaticallyAccepted:'Accords automatiques',humanConfirmed:'Textes confirmés',humanCorrected:'Textes corrigés',rejected:'Cadres sans texte',deferred:'Laissés pour plus tard',unresolved:'Textes à résoudre',auditPending:'Contrôles rapides restants',auditCompleted:'Contrôles effectués',auditFailed:'Erreurs trouvées par contrôle',inferenceFailed:'Lectures en échec',excludedPages:'Pages déjà soumises ignorées',appliedPages:'Pages envoyées',awaitingModeration:'Pages en attente de modération'};

function FullPage({jobId,page,regions,order,onSelect,activeId}) {
    const {url,error}=useBatchImage(jobId,page.id);
    return <div className={s.fullPage}>{error?<p role="alert">{error}</p>:url?
        <PageOverlay page={page} regions={regions} url={url} order={order} onSelect={onSelect} activeId={activeId}/>:<p role="status">Chargement de la page…</p>}</div>;
}
export default function BatchWorkspace({state,command,apply,applyAll,approve,activity,disabled,mangaSlug}) {
    const [tab,setTab]=useState(()=>state.pages.filter(p=>!p.excluded).every(p=>p.applied)?'send':'texts'),[regionId,setRegionId]=useState(null),[pageId,setPageId]=useState(null),[order,setOrder]=useState(null),[confirmApply,setConfirmApply]=useState(null),[geometryId,setGeometryId]=useState(null);
    const [bulk,setBulk]=useState(null),[reject,setReject]=useState(null);
    const flowRef=useRef(null);
    const pages=state.pages.filter(p=>!p.excluded).sort((a,b)=>a.number-b.number);
    const allRegions=state.regions.filter(r=>!r.retired&&pages.some(p=>p.id===r.pageId&&!p.applied)).sort((a,b)=>pages.find(p=>p.id===a.pageId).number-pages.find(p=>p.id===b.pageId).number||(a.suggestedOrder??Infinity)-(b.suggestedOrder??Infinity)||a.id.localeCompare(b.id));
    const queue=reviewItems(state),region=allRegions.find(r=>r.id===regionId)||queue[0],index=queue.findIndex(r=>r.id===region?.id);
    const page=pages.find(p=>p.id===(tab==='texts'?region?.pageId:pageId))||pages.find(p=>!p.coverage&&!p.applied)||pages[0];
    const regions=state.regions.filter(r=>r.pageId===page?.id&&!r.retired);
    const unchecked=pages.filter(p=>!p.coverage&&!p.applied);
    const next=()=>{setRegionId(queue.length>1||index<0?queue[(index+1)%queue.length]?.id||null:null);flowRef.current?.scrollIntoView?.({block:'start',behavior:'smooth'});};
    const selectPage=id=>{setPageId(id);setOrder(null);setGeometryId(null);};
    const covered=pages.filter(p=>p.coverage||p.applied).length;
    const applyBlocker=p=>{try{applyPreconditions(state,p.id);return null;}catch(e){return pageBlocker(e.code);}};
    const unsent=pages.filter(p=>!p.applied),blocked=unsent.filter(p=>applyBlocker(p));
    const awaiting=pages.filter(p=>p.applied&&p.moderationStatus!=='completed'),completed=pages.filter(p=>p.applied&&p.moderationStatus==='completed');
    const pageSaved=()=>{const remaining=unchecked.filter(p=>p.id!==page.id);if(remaining.length)selectPage(remaining[0].id);else setTab('send');};
    const readonly=disabled||Boolean(page?.applied);
    const pageOrder=order||page?.coverage?.order||[...regions].filter(r=>r.effectiveDecision.kind!=='rejected').sort((a,b)=>(a.suggestedOrder??Infinity)-(b.suggestedOrder??Infinity)||a.id.localeCompare(b.id)).map(r=>r.id);
    return <section ref={flowRef} aria-label="Vérification des résultats">
        <nav className={s.tabs} aria-label="Étapes de vérification">{[['texts','1. Textes',queue.length],['pages','2. Pages',`${covered}/${pages.length}`],['send','3. Envoi',null]].map(([id,label,count])=>
            <button key={id} className={`${s.tab} ${tab===id?s.selectedTab:''}`} aria-label={`${label}${count!==null?` · ${count}`:''}`} aria-current={tab===id?'page':undefined} onClick={()=>{if(id==='pages'&&tab==='texts'&&region)selectPage(region.pageId);setTab(id);}}>{label}{count!==null&&<span className={s.count}>{count}</span>}</button>)}</nav>
        {(state.summary.auditFailed>0||state.job.auditFailureDetected)&&<p className={s.note}>Une erreur a été corrigée lors du contrôle. Les autres accords restent acceptés ; aucune relecture intégrale n’est imposée.</p>}
        {!state.pages.some(p=>p.applied)&&<ReviewOptions key={`${state.job.id}:${state.job.config.ignoreCase}:${state.job.config.auditRate}`} config={state.job.config} command={command} disabled={disabled}/>}
        {tab==='texts'&&(region&&page?<><div className={s.reviewHeader}><div><h2 className={s.reviewHeadline}>{queue.length?`${queue.length} texte${queue.length>1?'s':''} à vérifier`:'Vérification des textes'}</h2>
            <p className={s.muted}>Comparez avec le texte original. Votre choix reste modifiable avant l’envoi.</p></div>
            <span className={s.pill}>Page {page.number}</span></div>
            <div className={s.reviewLayout}><div className={s.imagePanel}><BatchPageView key={page.id} compact jobId={state.job.id} page={page} regions={regions} region={region} onSelect={setRegionId}/></div>
                <div><div className={s.itemBar}><span>{region.audit?'Contrôle d’une lecture concordante':region.effectiveDecision.kind==='deferred'?'Texte laissé pour plus tard':'Lecture à confirmer'}</span>
                    <div className={s.actions}><button className={s.iconButton} aria-label="Texte précédent" disabled={index<=0} onClick={()=>setRegionId(queue[index-1].id)}><ChevronLeft size={14}/></button>
                    <button className={s.iconButton} aria-label="Texte suivant" disabled={queue.length<2} onClick={next}><ChevronRight size={14}/></button></div></div>
                    <BatchRegionReview key={`${region.id}:${region.revision}:${region.historyCursor}`} region={region} predictions={state.predictions.filter(p=>p.regionId===region.id)}
                        tasks={state.tasks.filter(t=>t.regionId===region.id&&!t.obsolete)} command={command} disabled={readonly}
                        onNext={next} onPrevious={()=>index>0&&setRegionId(queue[index-1].id)}/></div></div>
        </>:<div className={s.empty}><CheckCircle2 size={38}/><h2>Les textes sont prêts</h2><p>Les points à vérifier sont traités. Regardez maintenant les pages entières pour confirmer les cadres et l’ordre de lecture.</p>
            <button className={s.primary} onClick={()=>setTab('pages')}>Vérifier les pages →</button></div>)}
        {tab==='texts'&&<details className={s.details}><summary>Consulter tous les textes du chapitre</summary><div className={s.queueList}>{allRegions.map((r,i)=><button key={r.id} className={s.queueItem} onClick={()=>setRegionId(r.id)}>
            <span>{i+1}. {(r.effectiveDecision.text||r.vote.winner?.text||'Sans proposition').slice(0,80)}</span>{' '}<span>Page {pages.find(p=>p.id===r.pageId)?.number}</span></button>)}</div></details>}
        {tab==='pages'&&page&&<><div className={s.reviewHeader}><div><h2 className={s.reviewHeadline}>Vérifier les pages</h2><p className={s.muted}>{covered} sur {pages.length} vérifiées · les pages déjà soumises sont ignorées.</p></div>
            <select aria-label="Page à vérifier" className={`${s.select} ${s.pageSelect}`} value={page.id} onChange={e=>selectPage(e.target.value)}>{pages.map(p=><option key={p.id} value={p.id}>Page {p.number}{p.applied?' · envoyée':p.coverage?' · vérifiée':''}</option>)}</select></div>
            <div className={s.reviewLayout}><div className={s.imagePanel}><FullPage jobId={state.job.id} page={page} regions={regions} order={pageOrder} onSelect={setGeometryId} activeId={geometryId}/>
                {geometryId&&<div className={s.actions}><button className={s.quiet} onClick={()=>{setRegionId(geometryId);setTab('texts');}}>Relire le texte de ce cadre →</button>
                    <button className={`${s.quiet} ${s.danger}`} disabled={readonly} onClick={()=>setReject(regions.find(r=>r.id===geometryId))}>Supprimer ce cadre</button></div>}
                <div className={s.pageTools}><details className={s.details}><summary>Ajuster les cadres et voir la détection</summary>
                    <GeometryEditor key={`${page.id}:${page.revision}:${geometryId}`} page={page} regions={regions} active={regions.find(r=>r.id===geometryId)} command={command} disabled={readonly||state.pages.some(p=>p.applied)}/>
                    <DiscoveryEvidence page={page} tasks={state.tasks.filter(t=>t.pageId===page.id&&!t.regionId&&!t.obsolete)} predictions={state.predictions.filter(p=>p.pageId===page.id&&!p.regionId)} command={command} disabled={readonly||state.pages.some(p=>p.applied)}/>
                </details></div></div>
                <CoverageReview key={`${page.id}:${page.revision}:${regions.map(r=>r.effectiveDecision.kind).join(',')}`} page={page} regions={regions} command={command} disabled={readonly} onSaved={pageSaved} onOrderChange={setOrder}/></div>
        </>}
        {tab==='send'&&<><div className={s.reviewHeader}><div><h2 className={s.reviewHeadline}>Envoyer en modération</h2><p className={s.muted}>Chaque page doit être vérifiée avant son envoi. Les textes seront ensuite examinés en modération.</p></div></div>
            <div className={s.coverage}><div className={`${s.actions} ${s.between}`}><div><h3>{completed.length===pages.length?'Toutes les pages sont validées':unsent.length?'Terminer le chapitre':'Validation finale'}</h3>
                <p className={s.muted}>{unsent.length?`${unsent.length} pages à envoyer${blocked.length?` · ${blocked.length} à vérifier d’abord`:''}.`:`${completed.length} pages validées · ${awaiting.length} en attente.`}</p></div>
                {unsent.length>0?<button className={s.primary} disabled={disabled||blocked.length>0} onClick={()=>setBulk({kind:'send',key:crypto.randomUUID()})}>Envoyer toutes les pages ({unsent.length})</button>:
                    awaiting.length>0&&<button className={s.primary} disabled={disabled} onClick={()=>setBulk({kind:'approve',key:crypto.randomUUID()})}>Valider toutes les pages ({awaiting.length})</button>}</div>
                {activity&&<p role="status">{activity}</p>}
                {blocked.length>0&&<button className={s.quiet} onClick={()=>{selectPage(blocked[0].id);setTab('pages');}}>Vérifier les pages restantes →</button>}
            </div>
            <div className={s.publishList}>{pages.map(p=>{const blocker=p.applied?null:applyBlocker(p);return <article key={p.id} className={s.publishRow}><div><h3>Page {p.number}{p.applied?p.moderationStatus==='completed'?' · validée':' · envoyée':''}</h3>
                <p>{p.applied?p.moderationStatus==='completed'?'Validation terminée.':'Disponible en modération.':blocker||'Vérifications terminées. Prête à être envoyée.'}</p></div>
                {p.applied?<Link className={s.secondary} href={`/${mangaSlug}/moderation/page/${p.sourcePageId}`}>Voir en modération</Link>:
                    <button className={s.secondary} disabled={disabled||Boolean(blocker)} onClick={()=>setConfirmApply(p)}>Envoyer cette page</button>}</article>;})}</div>
            {!!queue.length&&<div className={s.sectionFooter}><p>{queue.length} textes demandent encore votre attention.</p><button className={s.primary} onClick={()=>setTab('texts')}>Reprendre la vérification →</button></div>}
        </>}
        <details className={s.details}><summary>Bilan détaillé</summary><dl className={s.advancedBody}>{Object.entries(SUMMARY).map(([key,label])=><div key={key} className={`${s.actions} ${s.between}`}><dt>{label}</dt><dd>{state.summary[key]??0}</dd></div>)}</dl></details>
        {confirmApply&&<div className={s.dialog}><section className={s.dialogCard} role="alertdialog" aria-modal="true" aria-labelledby="send-title"><h2 id="send-title">Envoyer la page {confirmApply.number} ?</h2>
            <p>Les annotations seront envoyées en modération. Cette page sera ensuite verrouillée dans cette analyse.</p><div className={s.actions}>
                <button className={s.primary} disabled={disabled} onClick={async()=>{const result=await apply(confirmApply.id);if(result!==null)setConfirmApply(null);}}>Confirmer l’envoi</button>
                <button className={s.secondary} onClick={()=>setConfirmApply(null)}>Revenir</button></div></section></div>}
        {bulk&&<div className={s.dialog}><section className={s.dialogCard} role="alertdialog" aria-modal="true" aria-labelledby="bulk-title"><h2 id="bulk-title">{bulk.kind==='send'?'Envoyer toutes les pages ?':'Valider toutes les pages ?'}</h2>
            <p>{bulk.kind==='send'?`${unsent.length} pages vérifiées seront envoyées en modération. Vous pourrez ensuite valider le chapitre en une seule fois.`:
                `${awaiting.length} pages de cette analyse seront marquées comme validées. Cette action est réservée aux administrateurs. Les autres chapitres et les pages exclues ne sont pas concernés.`}</p>
            {activity&&<p role="status">{activity}</p>}<div className={s.actions}><button className={s.primary} disabled={disabled} onClick={async()=>{
                const result=await(bulk.kind==='send'?applyAll():approve(bulk.key));if(result!==null)setBulk(null);
            }}>{bulk.kind==='send'?'Confirmer l’envoi de toutes les pages':'Confirmer la validation de toutes les pages'}</button>
                <button className={s.secondary} disabled={disabled} onClick={()=>setBulk(null)}>Revenir</button></div></section></div>}
        {reject&&<div className={s.dialog}><section className={s.dialogCard} role="alertdialog" aria-modal="true" aria-labelledby="reject-title"><h2 id="reject-title">Écarter ce cadre sans texte ?</h2>
            <p>Il sera exclu des annotations à envoyer. La décision reste modifiable dans « Consulter tous les textes ».</p><div className={s.actions}>
                <button className={s.primary} disabled={disabled} onClick={async()=>{const result=await command({type:'review',regionId:reject.id,revision:reject.revision,kind:'rejected',reason:'Décor sans texte'});if(result!==null){setReject(null);setOrder(null);}}}>Confirmer le retrait du cadre</button>
                <button className={s.secondary} disabled={disabled} onClick={()=>setReject(null)}>Conserver le cadre</button></div></section></div>}
    </section>;
}

function ReviewOptions({config,command,disabled}) {
    const [ignoreCase,setIgnoreCase]=useState(config.ignoreCase===true),[audit,setAudit]=useState((config.auditRate??.05)*100);
    const changed=ignoreCase!==(config.ignoreCase===true)||audit!==(config.auditRate??.05)*100;
    return <details className={s.details}><summary>Options de vérification</summary><div className={s.advancedBody}>
        <label className={s.check}><input type="checkbox" checked={ignoreCase} disabled={disabled} onChange={e=>setIgnoreCase(e.target.checked)}/>Privilégier les majuscules</label>
        <label>Contrôle aléatoire (%)<input type="number" min="0" max="100" value={audit} disabled={disabled} onChange={e=>setAudit(Number(e.target.value))}/></label>
        <p className={s.note}>À 0 %, aucun contrôle aléatoire. Les corrections déjà enregistrées sont conservées.</p>
        <button className={s.quiet} disabled={disabled||!changed||!Number.isFinite(audit)||audit<0||audit>100} onClick={()=>command({type:'review-options',ignoreCase,auditRate:audit/100})}>Appliquer les options</button>
    </div></details>;
}
