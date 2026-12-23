import React from 'react';
import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import BatchRegionReview,{AlignedTextDiff} from './BatchRegionReview';
import {CoverageReview} from './BatchPageView';
import domain from '@poneglyph/shared/ocr-batch';

afterEach(cleanup);
const props=()=>{
    const voters=Array.from({length:5},(_,i)=>({recognizerId:`m${i}`,executionKey:`e${i}`,artifactRevision:'r1',lineage:`f${i%2}`}));
    const r={id:'region',revision:1,imageFingerprint:'image',flags:[],history:[],historyCursor:-1,effectiveDecision:{kind:'unresolved'}};
    const predictions=voters.map((m,i)=>({...m,id:`p${i}`,regionId:r.id,regionRevision:1,imageFingerprint:'image',normalizationVersion:domain.NORMALIZATION_VERSION,
        attempt:1,outcome:'text',text:i===4?'B':'A',rawResponse:i===4?'<img src=x onerror=alert(1)>':'A'}));
    r.vote=domain.decide({config:{voters,policy:'supermajority'},region:r,predictions});
    return {region:r,predictions,tasks:[],command:vi.fn(),onNext:vi.fn(),onPrevious:vi.fn(),disabled:false};
};
describe('guided batch review',()=>{
    it('selection alone does not record human verification; confirmation preserves the chosen dissent',()=>{
        const p=props();render(<BatchRegionReview {...p}/>);
        expect(screen.getAllByRole('radio')).toHaveLength(2);
        fireEvent.click(screen.getByRole('radio',{name:/Lecture 2/}));
        expect(p.command).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText(/Valider et continuer/));
        expect(p.command).toHaveBeenCalledWith(expect.objectContaining({type:'review',kind:'confirmed',text:'B'}));
        expect(document.querySelector('img')).toBeNull();
        expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    });
    it('distinguishes correction, deferral and rejection with a reason',()=>{
        const p=props();render(<BatchRegionReview {...p}/>);
        fireEvent.click(screen.getByText(/Modifier le texte/));
        fireEvent.change(screen.getByRole('textbox',{name:'Transcription littérale corrigée'}),{target:{value:'lufffy !!'}});
        fireEvent.click(screen.getByText(/Enregistrer et continuer/));
        expect(p.command).toHaveBeenLastCalledWith(expect.objectContaining({kind:'corrected',text:'lufffy !!'}));
        fireEvent.click(screen.getByText('Passer pour l’instant'));expect(p.command).toHaveBeenLastCalledWith(expect.objectContaining({kind:'deferred'}));
        fireEvent.click(screen.getByRole('button',{name:'Supprimer ce cadre · pas de texte'}));
        fireEvent.change(screen.getByRole('textbox',{name:'Motif du rejet'}),{target:{value:'Décor sans texte'}});
        fireEvent.click(screen.getByText('Ce cadre ne contient pas de texte'));
        expect(p.command).toHaveBeenLastCalledWith(expect.objectContaining({kind:'rejected',reason:'Décor sans texte'}));
    });
    it('keyboard confirmation respects incomplete evidence and typing focus',()=>{
        const p=props();p.region.vote.failures=['m4'];render(<BatchRegionReview {...p}/>);
        fireEvent.keyDown(window,{key:'2'});fireEvent.keyDown(window,{key:'Enter'});expect(p.command).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByText(/Modifier le texte/));
        fireEvent.keyDown(screen.getByRole('textbox',{name:'Transcription littérale corrigée'}),{key:'Enter'});expect(p.command).not.toHaveBeenCalled();
        fireEvent.keyDown(window,{key:'2'});fireEvent.keyDown(window,{key:'Enter'});
        expect(p.command).toHaveBeenCalledWith(expect.objectContaining({text:'B',acknowledgeIncomplete:true}));
    });
    it('does not advance the queue after a failed command',async()=>{
        const p=props();p.command.mockResolvedValue(null);render(<BatchRegionReview {...p}/>);
        fireEvent.click(screen.getByText(/Valider et continuer/));await Promise.resolve();
        expect(p.onNext).not.toHaveBeenCalled();
    });
    it('reopening a human decision restores its chosen candidate or literal correction',()=>{
        const p=props();p.region.decision={kind:'confirmed',text:'B'};p.region.effectiveDecision={kind:'confirmed',text:'B'};
        const view=render(<BatchRegionReview {...p}/>);
        expect(screen.getByRole('radio',{name:/Lecture 2/})).toHaveAttribute('aria-checked','true');
        view.unmount();p.region.decision={kind:'corrected',text:'Correction personnelle !'};p.region.effectiveDecision={kind:'corrected',text:'Correction personnelle !'};
        render(<BatchRegionReview {...p}/>);
        expect(screen.getByRole('textbox',{name:'Transcription littérale corrigée'})).toHaveValue('Correction personnelle !');
    });
    it('aligned diff localizes inserted words',()=>{
        const {container}=render(<AlignedTextDiff before="Le chat dort" after="Le petit chat dort"/>);
        expect(container.querySelectorAll('del')).toHaveLength(0);expect(container.querySelector('ins').textContent).toBe('+petit');
    });
    it('requires independent page inspection and explicit textless acknowledgement',()=>{
        const command=vi.fn();render(<CoverageReview page={{id:'p',number:3,revision:1,discovered:true}} regions={[]} command={command}/>);
        const submit=screen.getByText(/Confirmer la page et continuer/);expect(submit).toBeDisabled();
        const checks=screen.getAllByRole('checkbox');fireEvent.click(checks[0]);expect(submit).toBeDisabled();fireEvent.click(checks[1]);fireEvent.click(submit);
        expect(command).toHaveBeenCalledWith(expect.objectContaining({type:'coverage',textless:true,order:[]}));
    });
    it('keeps the overlay order synchronized and requires acknowledgement of flagged geometry',()=>{
        const command=vi.fn(),onOrderChange=vi.fn();
        render(<CoverageReview page={{id:'p',number:3,revision:1,discovered:true}} regions={[
            {id:'a',flags:['reading_order_conflict'],suggestedOrder:1,effectiveDecision:{kind:'auto',text:'A'},vote:{}},
            {id:'b',flags:[],suggestedOrder:2,effectiveDecision:{kind:'auto',text:'B'},vote:{}}
        ]} command={command} onOrderChange={onOrderChange}/>);
        fireEvent.click(screen.getByRole('button',{name:'Descendre la zone 1'}));expect(onOrderChange).toHaveBeenCalledWith(['b','a']);
        const checks=screen.getAllByRole('checkbox');fireEvent.click(checks[1]);expect(screen.getByText(/Confirmer la page et continuer/)).toBeDisabled();
        fireEvent.click(checks[0]);fireEvent.click(screen.getByText(/Confirmer la page et continuer/));
        expect(command).toHaveBeenCalledWith(expect.objectContaining({order:['b','a'],acknowledgeFindings:true}));
    });
});
