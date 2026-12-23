export function reviewItems(state) {
    const pages=new Map(state.pages.map(p=>[p.id,p]));
    return state.regions.filter(r=>{
        const page=pages.get(r.pageId);
        if(r.retired||!page||page.excluded||page.applied)return false;
        return ['unresolved','deferred'].includes(r.effectiveDecision.kind)||Boolean(r.audit&&!r.decision?.auditOutcome);
    }).sort((a,b)=>Number(a.effectiveDecision.kind==='deferred')-Number(b.effectiveDecision.kind==='deferred')
        ||Number(!a.flags?.length&&!a.vote?.failures?.length)-Number(!b.flags?.length&&!b.vote?.failures?.length)
        ||Number(a.effectiveDecision.kind!=='unresolved')-Number(b.effectiveDecision.kind!=='unresolved')
        ||pages.get(a.pageId).number-pages.get(b.pageId).number
        ||(a.suggestedOrder??Infinity)-(b.suggestedOrder??Infinity)||a.id.localeCompare(b.id));
}

export function pageProgress(state) {
    const pages=state.pages.filter(p=>!p.excluded&&!p.applied).sort((a,b)=>a.number-b.number);
    const done=pages.filter(p=>p.discovered&&state.tasks.filter(t=>t.pageId===p.id&&!t.obsolete).every(t=>t.status==='finished'));
    const current=pages.find(p=>!done.some(d=>d.id===p.id));
    const fraction=pages.reduce((total,page)=>{
        if(done.some(p=>p.id===page.id))return total+1;
        const tasks=state.tasks.filter(t=>t.pageId===page.id&&!t.obsolete);
        const discovery=tasks.filter(t=>!t.regionId),crops=tasks.filter(t=>t.regionId);
        const detected=page.discovered?1:discovery.length?discovery.filter(t=>t.status==='finished').length/discovery.length:0;
        const read=crops.length?crops.filter(t=>t.status==='finished').length/crops.length:0;
        return total+0.2*detected+0.8*read;
    },0);
    return {total:pages.length,done:done.length,current,index:current?pages.indexOf(current)+1:pages.length,
        percent:pages.length?Math.min(100,Math.round(fraction/pages.length*100)):100};
}

export const pageBlocker = code => ({
    page_unavailable:'Cette page est déjà protégée.',job_cancelled:'Cette analyse a été annulée.',
    audit_not_frozen:'Préparez d’abord la vérification des textes.',audit_pending:'Terminez les contrôles rapides des textes.',
    coverage_required:'Vérifiez l’image et l’ordre des textes de cette page.',review_pending:'Certains textes de cette page demandent encore votre choix.',
    structure_unresolved:'Vérifiez les cadres et leur ordre sur cette page.',textless_ack_required:'Confirmez que cette page ne contient aucun texte.',
    invalid_findings_unresolved:'Vérifiez les cadres signalés sur cette page.',discovery_failure_unresolved:'Vérifiez les zones que l’analyse n’a pas pu lire.'
}[code]||'Cette page nécessite encore une vérification.');
