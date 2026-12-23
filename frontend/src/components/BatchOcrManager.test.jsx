import React from 'react';
import {render,screen,fireEvent,cleanup,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({batch:null}));
vi.mock('@/hooks/useOcrBatch',()=>({useOcrBatch:()=>mocks.batch,batchError:e=>e.message}));
vi.mock('next/navigation',()=>({useParams:()=>({mangaSlug:'one-piece'})}));
vi.mock('next/link',()=>({default:({children,...props})=><a {...props}>{children}</a>}));
vi.mock('@/lib/api',()=>({getAdminHierarchy:async()=>({data:[{numero:8,chapitres:[{id:85,numero:69,titre:'Arlong Park'}]}]})}));
vi.mock('./ocr-batch/BatchWorkspace',()=>({default:()=> <div>Review workspace</div>}));
import BatchOcrManager from './BatchOcrManager';
afterEach(cleanup);
beforeEach(()=>{window.scrollTo=vi.fn();mocks.batch={state:null,jobs:[],catalog:[{executionKey:'lighton3BubbleWebgpu',task:'region-transcription',supported:true,label:'LightOn'}],
    running:false,error:'',activity:'',setError:vi.fn(),create:vi.fn().mockResolvedValue({job:{id:'new'}}),run:vi.fn(),stop:vi.fn(),open:vi.fn(),command:vi.fn(),apply:vi.fn(),dismiss:vi.fn()};});
describe('chapter transcription entry point',()=>{
    it('accepts zero random audit and allows disabling the uppercase preference',async()=>{
        render(<BatchOcrManager/>);await screen.findByRole('option',{name:/Chapitre 69/});
        fireEvent.change(screen.getByRole('combobox',{name:'Chapitre'}),{target:{value:'85'}});
        expect(screen.getByRole('checkbox',{name:'Privilégier les majuscules',hidden:true})).toBeChecked();
        fireEvent.change(screen.getByRole('spinbutton',{name:'Contrôle aléatoire (%)',hidden:true}),{target:{value:'0'}});
        fireEvent.click(screen.getByRole('checkbox',{name:'Privilégier les majuscules',hidden:true}));
        fireEvent.click(screen.getByRole('button',{name:/Lancer l’analyse/}));
        await waitFor(()=>expect(mocks.batch.create).toHaveBeenCalledWith(85,expect.objectContaining({ignoreCase:false,auditRate:0})));
    });
    it('starts analysis from a chapter choice with defaults, without exposing advanced settings',async()=>{
        render(<BatchOcrManager/>);await screen.findByRole('option',{name:/Chapitre 69/});
        expect(document.querySelector('details[open]')).toBeNull();
        fireEvent.change(screen.getByRole('combobox',{name:'Chapitre'}),{target:{value:'85'}});
        fireEvent.click(screen.getByRole('button',{name:/Lancer l’analyse/}));
        await waitFor(()=>expect(mocks.batch.run).toHaveBeenCalledOnce());
        expect(mocks.batch.create).toHaveBeenCalledWith(85,expect.objectContaining({voterKeys:expect.arrayContaining(['poneglyphLocal']),policy:'supermajority',auditRate:.05,ignoreCase:true}));
    });
    it('does not start inference if preparation fails',async()=>{
        mocks.batch.create.mockRejectedValue(new Error('Modèle indisponible'));
        render(<BatchOcrManager/>);await screen.findByRole('option',{name:/Chapitre 69/});
        fireEvent.change(screen.getByRole('combobox',{name:'Chapitre'}),{target:{value:'85'}});
        fireEvent.click(screen.getByRole('button',{name:/Lancer l’analyse/}));
        await waitFor(()=>expect(mocks.batch.setError).toHaveBeenCalledWith('Modèle indisponible'));
        expect(mocks.batch.run).not.toHaveBeenCalled();
    });
    it('focuses running analysis on progress and pause, with no configuration or review shown',()=>{
        mocks.batch.running=true;
        mocks.batch.state={job:{id:'j',status:'running',config:{voters:[]}},pages:[{id:'p',number:1,discovered:false}],tasks:[],summary:{excludedPages:0}};
        render(<BatchOcrManager/>);
        expect(screen.getByRole('button',{name:/Mettre en pause/})).toBeEnabled();
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(screen.queryByText('Review workspace')).toBeNull();
        fireEvent.click(screen.getByRole('button',{name:/Mettre en pause/}));
        expect(mocks.batch.stop).toHaveBeenCalled();
    });
    it('prepares the mandatory audit behind the plain-language verification action',()=>{
        mocks.batch.state={job:{id:'j',status:'running',config:{voters:[]}},pages:[{id:'p',number:1,discovered:true}],tasks:[],summary:{excludedPages:0},inferenceSettled:true};
        render(<BatchOcrManager/>);
        expect(screen.queryByText(/Figer/)).toBeNull();
        fireEvent.click(screen.getByRole('button',{name:/Vérifier les résultats/}));
        expect(mocks.batch.command).toHaveBeenCalledWith({type:'freeze-audit'});
    });
    it('shows actual simultaneous models and pages rather than just the most recent task',()=>{
        mocks.batch.running=true;
        mocks.batch.state={job:{id:'j',status:'running',config:{voters:[]}},pages:[{id:'p1',number:1},{id:'p2',number:2}],
            tasks:[{id:'t1',pageId:'p1',status:'running',model:{executionKey:'page',label:'Lecture de page'}},
                {id:'t2',pageId:'p2',status:'running',model:{executionKey:'page',label:'Lecture de page'}},
                {id:'t3',pageId:'p1',status:'running',model:{executionKey:'native',label:'Poneglyph'}}],summary:{excludedPages:0}};
        render(<BatchOcrManager/>);
        expect(screen.getByText('2 modèles · 2 pages en cours en parallèle')).toBeVisible();
        expect(screen.getByLabelText('Lectures en cours').querySelectorAll('li')).toHaveLength(3);
    });
});
