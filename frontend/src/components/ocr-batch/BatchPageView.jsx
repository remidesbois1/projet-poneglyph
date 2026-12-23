'use client';
import { useEffect,useState } from 'react';
import { ocrBatchApi } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { outcomeLabel } from './labels';
import s from './BatchFlow.module.css';

export function useBatchImage(jobId,pageId,thumbnail=false) {
    const [image,setImage]=useState(null),[error,setError]=useState('');
    useEffect(()=>{
        const controller=new AbortController();let url;
        if(!pageId)return;
        ocrBatchApi.image(jobId,pageId,controller.signal,thumbnail).then(blob=>{
            if(controller.signal.aborted)return;
            url=URL.createObjectURL(blob);setImage({pageId,url});setError('');
        }).catch(e=>{if(!controller.signal.aborted)setError(e.message||'Image indisponible.');});
        return()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
    },[jobId,pageId,thumbnail]);
    return {url:image?.pageId===pageId?image.url:null,error};
}

function ContactPage({jobId,page,regions,onSelect}) {
    const {url,error}=useBatchImage(jobId,page.excluded?null:page.id,true);
    return <article className="rounded border p-2"><Button variant="outline" onClick={()=>onSelect(page.id)}>Page {page.number}</Button>
        {url&&<PageOverlay page={page} regions={regions} url={url} onSelect={()=>onSelect(page.id)} order={page.coverage?.order}/>}
        <p className="text-xs">{page.excluded?'Exclue':error||`${regions.length} zones · ${page.coverage?'couverture vérifiée':'couverture à vérifier'}`}</p></article>;
}
export function ChapterContactSheet({state,onSelect}) {
    const [open,setOpen]=useState(false),[offset,setOffset]=useState(0);
    const pages=[...state.pages].sort((a,b)=>a.number-b.number);
    return <section className="space-y-2"><Button variant="outline" onClick={()=>setOpen(!open)}>{open?'Fermer':'Ouvrir'} la planche de contrôle du chapitre</Button>
        {open&&<><div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">{pages.slice(offset,offset+6).map(page=><ContactPage key={page.id}
            jobId={state.job.id} page={page} regions={state.regions.filter(r=>r.pageId===page.id&&!r.retired)} onSelect={onSelect}/>)}</div>
            <div className="flex gap-2"><Button variant="outline" disabled={!offset} onClick={()=>setOffset(offset-6)}>Pages précédentes</Button>
                <Button variant="outline" disabled={offset+6>=pages.length} onClick={()=>setOffset(offset+6)}>Pages suivantes</Button></div></>}
    </section>;
}
export function PageOverlay({page,regions,activeId,url,onSelect,order}) {
    return <svg viewBox={`0 0 ${page.width} ${page.height}`} className="max-h-[70vh] w-full bg-white" role="img" aria-label={`Page ${page.number} avec ses zones de texte`}>
        <image href={url} width={page.width} height={page.height}/>
        {regions.map((r,i)=><g key={r.id} role="button" tabIndex={0} aria-label={`Zone ${i+1}${r.id===activeId?', active':''}`}
            onClick={()=>onSelect?.(r.id)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect?.(r.id);}}}>
            <rect {...{x:r.geometry.x,y:r.geometry.y,width:r.geometry.w,height:r.geometry.h}} fill={r.id===activeId?'#fbbf2422':'transparent'}
                stroke={r.id===activeId?'#d97706':'#2563eb'} strokeWidth={r.id===activeId?5:2} vectorEffect="non-scaling-stroke"/>
            <text x={r.geometry.x+3} y={r.geometry.y+18} fontSize={Math.max(16,page.width/50)} fill="#111" stroke="white" strokeWidth="3" paintOrder="stroke">
                {order?.includes(r.id)?order.indexOf(r.id)+1:`?${i+1}`}{r.id===activeId?' ◀':''}
            </text>
        </g>)}
    </svg>;
}
export default function BatchPageView({jobId,page,regions,region,onSelect,compact=false}) {
    const {url,error}=useBatchImage(jobId,page.excluded?null:page.id),[zoom,setZoom]=useState(1);
    if(page.excluded)return <p>{page.exclusionReason}</p>;
    if(error)return <p role="alert">{error}</p>;
    if(!url)return <p role="status">Chargement de la page originale…</p>;
    return <div className="space-y-4">
        {region&&<div className="rounded-lg border p-3"><div className="flex items-center justify-between gap-2"><h3 className="font-medium">Texte original · page {page.number}</h3>
            <label>Zoom <input type="range" min="1" max="4" step="0.5" value={zoom} onChange={e=>setZoom(Number(e.target.value))}/></label></div>
            <div className="max-h-96 overflow-auto"><svg role="img" aria-label="Texte à transcrire dans son crop" viewBox={`${region.geometry.x} ${region.geometry.y} ${region.geometry.w} ${region.geometry.h}`}
                style={{width:`${100*zoom}%`,height:Math.min(384,region.geometry.h*2)*zoom}} className="bg-white">
                <image href={url} width={page.width} height={page.height}/>
            </svg></div></div>}
        <details open={compact?undefined:true}><summary className="mb-2 cursor-pointer font-medium">Voir la page entière</summary>
            <PageOverlay page={page} regions={regions} activeId={region?.id} url={url} onSelect={onSelect} order={page.coverage?.order}/>
            <a href={url} target="_blank" rel="noreferrer" className="text-sm underline">Ouvrir l’original pour zoomer</a>
        </details>
    </div>;
}

export function GeometryEditor({page,regions,active,command,disabled}) {
    const [replace,setReplace]=useState(active?[active.id]:[]);
    const [boxes,setBoxes]=useState([active?.geometry||{x:0,y:0,w:Math.min(100,page.width),h:Math.min(100,page.height)}]);
    const update=(index,key,value)=>setBoxes(all=>all.map((b,i)=>i===index?{...b,[key]:Number(value)}:b));
    return <details className="rounded border p-3"><summary className="cursor-pointer font-medium">Ajouter, corriger, scinder ou fusionner des zones</summary>
        <p className="my-2 text-sm">Choisissez les zones à remplacer, puis indiquez les nouveaux rectangles dans l’image originale. Une liste vide ajoute des zones. Les preuves affectées seront invalidées et les moteurs devront être relancés.</p>
        <div className="max-h-40 overflow-auto">{regions.map((r,i)=><label key={r.id} className="mr-4 inline-flex gap-1">
            <input type="checkbox" checked={replace.includes(r.id)} disabled={Boolean(r.existingBubbleId)||disabled}
                onChange={()=>setReplace(all=>all.includes(r.id)?all.filter(id=>id!==r.id):[...all,r.id])}/>Zone {i+1}{r.existingBubbleId?' (existante)':''}</label>)}</div>
        {boxes.map((box,i)=><div key={i} className="my-2 flex flex-wrap gap-2">{['x','y','w','h'].map(key=><label key={key}>{key}
            <input className="ml-1 w-20 rounded border bg-background p-1" type="number" value={box[key]} min={key==='x'||key==='y'?0:1}
                aria-label={`Rectangle ${i+1} ${key}`} onChange={e=>update(i,key,e.target.value)} disabled={disabled}/></label>)}
            {boxes.length>1&&<Button variant="outline" size="sm" onClick={()=>setBoxes(all=>all.filter((_,j)=>j!==i))}>Retirer ce rectangle</Button>}</div>)}
        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled||boxes.length>=20} onClick={()=>setBoxes(all=>[...all,{...all[0]}])}>Ajouter un rectangle de sortie</Button>
            <Button disabled={disabled||!page.discovered} onClick={()=>command({type:'geometry',pageId:page.id,revision:page.revision,replaceIds:replace,geometries:boxes})}>Confirmer la nouvelle géométrie</Button></div>
    </details>;
}

export function CoverageReview({page,regions,command,disabled,onSaved,onOrderChange}) {
    const retained=regions.filter(r=>r.effectiveDecision.kind!=='rejected');
    const [order,setOrder]=useState(()=>page.coverage?.order||[...retained].sort((a,b)=>(a.suggestedOrder??Infinity)-(b.suggestedOrder??Infinity)||a.id.localeCompare(b.id)).map(r=>r.id));
    const [checked,setChecked]=useState(false),[textless,setTextless]=useState(false),[ack,setAck]=useState(false);
    const move=(index,delta)=>{const next=[...order];[next[index],next[index+delta]]=[next[index+delta],next[index]];setOrder(next);onOrderChange?.(next);};
    const issues=Boolean(page.discoveryErrors?.length||page.invalidFindings?.length||regions.some(r=>r.flags.length));
    return <section className={s.coverage} aria-label="Vérifier la couverture et l’ordre">
        <h3>Tout est bien repéré ?</h3>
        <p className={s.muted}>Regardez la page entière. Vérifiez qu’aucun texte ne manque, puis ajustez l’ordre de lecture avec les flèches.</p>
        <ol className={s.orderList}>{order.map((id,i)=>{const r=regions.find(r=>r.id===id);return <li key={id} className={s.orderItem}>
            <span className={s.orderNumber}>{i+1}.</span><span className={s.orderText} title={r?.effectiveDecision.text||r?.vote.winner?.text}>{r?.effectiveDecision.text||r?.vote.winner?.text||'Texte à vérifier'}</span>
            <span className={s.orderControls}><button className={s.iconButton} aria-label={`Monter la zone ${i+1}`} disabled={disabled||i===0} onClick={()=>move(i,-1)}>↑</button>
            <button className={s.iconButton} aria-label={`Descendre la zone ${i+1}`} disabled={disabled||i===order.length-1} onClick={()=>move(i,1)}>↓</button></span>
        </li>;})}</ol>
        {issues&&<div className={s.auditHint}><p>Des cadres ou leur ordre demandent une attention particulière. Vérifiez-les sur l’image ; utilisez « Ajuster les cadres » si nécessaire.</p>
            <details className={s.details}><summary>Voir les signalements</summary><ul>{page.discoveryErrors?.map((e,i)=><li key={i}>{e.source} : {e.reason}</li>)}
                {page.invalidFindings?.map((e,i)=><li key={i}>Cadre invalide · {e.source} · {e.finding?.text||'sans texte'}</li>)}
                {regions.filter(r=>r.flags.length).map(r=><li key={r.id}>{r.vote.winner?.text||'Cadre sans texte'} : {r.flags.join(', ')}</li>)}</ul></details>
            <label className={s.check}><input type="checkbox" checked={ack} disabled={disabled} onChange={e=>setAck(e.target.checked)}/>J’ai vérifié les signalements et résolu les ambiguïtés de découpage et d’ordre sur l’image.</label>
        </div>}
        {!retained.length&&<label className={s.check}><input type="checkbox" checked={textless} disabled={disabled} onChange={e=>setTextless(e.target.checked)}/>Je confirme explicitement que cette page ne contient aucun texte à annoter.</label>}
        <label className={s.check}><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>setChecked(e.target.checked)}/>J’ai inspecté la page entière et confirmé l’ordre de toutes les zones conservées.</label>
        <button className={`${s.primary} ${s.wide}`} style={{marginTop:22}} disabled={disabled||!page.discovered||!checked||(issues&&!ack)||(!retained.length&&!textless)}
            onClick={async()=>{const result=await command({type:'coverage',pageId:page.id,revision:page.revision,order,textless,acknowledgeFindings:ack});if(result!==null)onSaved?.();}}>Confirmer la page et continuer →</button>
        {page.coverage&&<p className={s.note}>Cette page a déjà été vérifiée. Un changement de texte demandera une nouvelle vérification.</p>}
    </section>;
}

export function DiscoveryEvidence({page,tasks,predictions,command,disabled}) {
    const [resetId,setResetId]=useState(null);
    return <details className="space-y-3 rounded border p-3"><summary className="cursor-pointer font-medium">Preuves de page · détection et OCR en contexte</summary>
        <p className="text-sm">Ces sorties servent à trouver les zones et suggérer leur ordre. Elles ne sont pas des votes supplémentaires sur les crops.</p>
        {tasks.map(task=>{
            const result=predictions.find(p=>p.taskId===task.id&&p.attempt===task.attempt);
            return <article key={task.id} className="space-y-2 border-t py-3"><p>{task.model.label} · {outcomeLabel(result?.outcome)} · tentative {task.attempt}</p>
                {result?.error&&<p role="alert">{result.error.message}</p>}
                <details><summary>Sortie brute et coordonnées sources ({result?.findings?.length||0} zones)</summary>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{result?.rawResponse??'Sortie brute non fournie par ce moteur.'}</pre>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(result?.findings||[],null,2)}</pre></details>
                <Button size="sm" variant="outline" disabled={disabled||!page.discovered||task.status!=='finished'} onClick={()=>setResetId(task.id)}>Relancer la découverte…</Button>
            </article>;
        })}
        {resetId&&<div role="alertdialog" aria-label="Recalculer les zones de la page"><p>Cette reprise retire les zones préparées de cette page, invalide leurs choix humains et la couverture, puis relance tous leurs crops. L’historique est conservé. Les annotations existantes restent protégées.</p>
            <Button disabled={disabled} onClick={async()=>{await command({type:'retry-discovery',taskId:resetId,pageRevision:page.revision,confirmReset:true});setResetId(null);}}>Confirmer la reprise de cette page</Button>
            <Button variant="outline" onClick={()=>setResetId(null)}>Conserver la préparation</Button></div>}
    </details>;
}
