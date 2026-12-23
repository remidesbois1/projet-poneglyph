import Link from 'next/link';
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, Pencil, Plus, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { summarizeImport } from '@/lib/tomeImport';
import { cn } from '@/lib/utils';

const TONES = {
    success: 'border-emerald-400/35 bg-emerald-500/14 text-emerald-300',
    warning: 'border-amber-400/35 bg-amber-500/14 text-amber-300',
    error: 'border-red-400/35 bg-red-500/14 text-red-300',
};

export default function ResultStep({ results, uploading, progress, onRetry, onFix, onRestart, adminHref }) {
    const summary = summarizeImport(results);
    const Icon = summary.tone === 'success' ? CheckCircle2 : AlertCircle;
    return (
        <Card className="poneglyph-panel mx-auto max-w-2xl rounded-xl">
            <CardContent className="space-y-6 py-12 text-center">
                <div className={cn('mx-auto flex h-16 w-16 items-center justify-center rounded-full border', TONES[summary.tone])}>
                    <Icon className="h-8 w-8" />
                </div>
                <div role={summary.tone === 'success' ? 'status' : 'alert'}>
                    <h2 className="text-2xl font-bold text-white">{summary.title}</h2>
                    {summary.remaining > 0 && (
                        <p className="mt-2 text-slate-300">
                            Les chapitres ci-dessous signalés en erreur ne sont pas dans le tome tels que vous les avez préparés.
                        </p>
                    )}
                </div>
                <ul className="space-y-2 rounded-xl border border-white/12 bg-white/[0.06] p-4 text-left">
                    {results.map((result) => (
                        <li key={result.chapterId} className="flex items-start justify-between gap-4 text-sm">
                            <span className="shrink-0 font-medium text-slate-200">Chapitre {result.numero}</span>
                            {result.status === 'created'
                                ? <span className="text-emerald-300">{result.pages} pages importées</span>
                                : <span className="text-right text-xs text-red-300">{result.error}</span>}
                        </li>
                    ))}
                </ul>
                <div className="flex flex-wrap justify-center gap-3 pt-4">
                    {summary.failed > 0 && (
                        <Button onClick={onRetry} disabled={uploading}>
                            {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
                            {uploading
                                ? `Nouvel essai… ${progress ? `${progress.done}/${progress.total}` : ''}`
                                : `Réessayer ${summary.failed} chapitre(s) en échec`}
                        </Button>
                    )}
                    {summary.remaining > 0 && (
                        <Button variant="outline" onClick={onFix} disabled={uploading}>
                            <Pencil className="mr-2 h-4 w-4" /> Corriger les chapitres restants
                        </Button>
                    )}
                    <Button asChild variant="outline">
                        <Link href={adminHref}><ArrowLeft className="mr-2 h-4 w-4" /> Retour à l’administration</Link>
                    </Button>
                    <Button variant={summary.remaining ? 'ghost' : 'default'} onClick={onRestart} disabled={uploading}>
                        <Plus className="mr-2 h-4 w-4" /> Importer un autre tome
                    </Button>
                </div>
            </CardContent>
        </Card>
    );
}
