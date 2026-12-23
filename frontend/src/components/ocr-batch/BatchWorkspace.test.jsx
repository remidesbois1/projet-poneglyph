import React from 'react';
import {render,screen,fireEvent,cleanup,act} from '@testing-library/react';
import domain from '@poneglyph/shared/ocr-batch';
import {afterEach,describe,it,expect,vi} from 'vitest';
vi.mock('./BatchPageView',()=>({default:()=> <div>Image originale</div>,CoverageReview:()=> <div>Inspection de page</div>,
    GeometryEditor:()=>null,PageOverlay:()=>null,useBatchImage:()=>({url:null}),DiscoveryEvidence:()=>null}));
import BatchWorkspace from './BatchWorkspace';
afterEach(cleanup);
const makeState=()=>({job:{id:'j',config:{}},pages:[{id:'p',number:1,revision:1}],predictions:[],tasks:[],summary:{auditFailed:0},
    regions:[{id:'r',pageId:'p',revision:1,history:[],historyCursor:-1,flags:[],effectiveDecision:{kind:'unresolved'},
        vote:{groups:[{key:'A',text:'Texte',count:5,supporters:[],lineages:[],predictionIds:[]}],n:5,missing:[],failures:[],abstentions:[],winner:{text:'Texte'},successful:5}}]});
describe('guided review progression',()=>{
    it('retains other automatic agreements after a failed audit and edits preferences without rerunning models',async()=>{
        const state=makeState();state.summary.auditFailed=1;state.job.expandedReview=true;
        state.regions[0].effectiveDecision={kind:'auto',text:'Texte'};
        const command=vi.fn();render(<BatchWorkspace state={state} command={command}/>);
        expect(screen.getByText('Les textes sont prêts')).toBeInTheDocument();
        expect(screen.queryByRole('button',{name:'Relire tous les textes'})).toBeNull();
        fireEvent.click(screen.getByText('Options de vérification'));
        fireEvent.change(screen.getByRole('spinbutton',{name:'Contrôle aléatoire (%)'}),{target:{value:'0'}});
        fireEvent.click(screen.getByRole('checkbox',{name:'Privilégier les majuscules'}));
        fireEvent.click(screen.getByRole('button',{name:'Appliquer les options'}));
        expect(command).toHaveBeenCalledWith({type:'review-options',ignoreCase:true,auditRate:0});
    });
    it('previews a chapter-scoped final approval and submits only after explicit confirmation',async()=>{
        const state=makeState();state.pages[0].applied=true;state.pages[0].moderationStatus='pending_review';
        state.pages.push({id:'excluded',excluded:true,number:2,moderationStatus:'pending_review'});
        const approve=vi.fn().mockResolvedValue({});
        render(<BatchWorkspace state={state} command={vi.fn()} apply={vi.fn()} approve={approve}/>);
        fireEvent.click(screen.getByRole('button',{name:'Valider toutes les pages (1)'}));
        expect(screen.getByRole('alertdialog')).toBeInTheDocument();expect(approve).not.toHaveBeenCalled();
        await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Confirmer la validation de toutes les pages'})));
        expect(approve).toHaveBeenCalledWith(expect.any(String));expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    it('bulk sending stays disabled until every remaining page satisfies the existing review checks',async()=>{
        const state=makeState(),applyAll=vi.fn().mockResolvedValue({});
        const check=vi.spyOn(domain,'applyPreconditions').mockImplementation(()=>{throw Object.assign(new Error(),{code:'coverage_required'});});
        const view=render(<BatchWorkspace state={state} command={vi.fn()} apply={vi.fn()} applyAll={applyAll}/>);
        fireEvent.click(screen.getByRole('button',{name:/3. Envoi/}));
        expect(screen.getByRole('button',{name:'Envoyer toutes les pages (1)'})).toBeDisabled();
        check.mockImplementation(()=>[]);view.rerender(<BatchWorkspace state={{...state}} command={vi.fn()} apply={vi.fn()} applyAll={applyAll}/>);
        fireEvent.click(screen.getByRole('button',{name:'Envoyer toutes les pages (1)'}));
        expect(applyAll).not.toHaveBeenCalled();
        await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Confirmer l’envoi de toutes les pages'})));
        expect(applyAll).toHaveBeenCalledOnce();check.mockRestore();
    });
    it('shows completion after the last confirmation and retains access to previously handled texts',async()=>{
        window.scrollTo=vi.fn();const state=makeState(),command=vi.fn().mockResolvedValue({});
        const view=render(<BatchWorkspace state={state} command={command} apply={vi.fn()}/>);
        await act(async()=>fireEvent.click(screen.getByText(/Valider et continuer/)));
        const updated={...state,regions:[{...state.regions[0],effectiveDecision:{kind:'confirmed',text:'Texte'}}]};
        view.rerender(<BatchWorkspace state={updated} command={command} apply={vi.fn()}/>);
        expect(screen.getByText('Les textes sont prêts')).toBeInTheDocument();
        fireEvent.click(screen.getByText('Consulter tous les textes du chapitre'));
        fireEvent.click(screen.getByRole('button',{name:/1. Texte Page 1/}));
        expect(screen.getByRole('radio')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button',{name:/2. Pages/}));
        expect(screen.getByText('Inspection de page')).toBeInTheDocument();
    });
    it('keeps the current text’s page when switching to the full-page inspection',()=>{
        const state=makeState();state.pages.push({id:'second',number:2,revision:1});state.regions[0].pageId='second';
        render(<BatchWorkspace state={state} command={vi.fn()} apply={vi.fn()}/>);
        fireEvent.click(screen.getByRole('button',{name:/2. Pages/}));
        expect(screen.getByRole('combobox',{name:'Page à vérifier'})).toHaveValue('second');
    });
});
