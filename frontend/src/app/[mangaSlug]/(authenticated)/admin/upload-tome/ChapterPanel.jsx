import { Layers, Loader2, MousePointerClick, Plus, Square, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { pagesOfChapter } from '@/lib/tomeImport';
import { cn } from '@/lib/utils';
import { CHAPTER_COLORS } from './chapterColors';
import TomeSelect from './TomeSelect';

function ChapterRow({ chapter, pageCount, issue, assigning, disabled, onChange, onRemove, onAssign }) {
    const colors = CHAPTER_COLORS[chapter.colorIndex];
    const name = chapter.numero || 'sans numéro';
    return (
        <div className={cn('space-y-2 rounded-xl border-2 p-3', assigning ? `${colors.border} ${colors.bg}` : 'border-white/12 bg-white/[0.055]')}>
            <div className="flex items-center gap-2">
                <div className={cn('h-3 w-3 shrink-0 rounded-full', colors.ribbon)} />
                <Input
                    value={chapter.numero}
                    onChange={(event) => onChange({ numero: event.target.value === '' ? '' : Number(event.target.value) })}
                    className="h-8 w-20 text-center text-xs font-bold"
                    type="number"
                    min="1"
                    aria-label="Numéro du chapitre"
                    aria-invalid={Boolean(issue)}
                    disabled={disabled}
                />
                <Input
                    value={chapter.titre}
                    onChange={(event) => onChange({ titre: event.target.value })}
                    className="h-8 flex-1 text-xs"
                    placeholder="Titre"
                    aria-label={`Titre du chapitre ${name}`}
                    disabled={disabled}
                />
                <Button variant="ghost" size="icon" className="h-8 w-8 text-slate-300 hover:text-red-300" aria-label={`Supprimer le chapitre ${name}`} disabled={disabled} onClick={onRemove}>
                    <X className="h-3.5 w-3.5" />
                </Button>
            </div>
            <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-slate-300">{pageCount} page(s)</span>
                <Button variant={assigning ? 'default' : 'outline'} size="sm" className="h-7 text-xs" disabled={disabled} onClick={onAssign}>
                    <MousePointerClick className="mr-1 h-3 w-3" />
                    {assigning ? 'Annuler l’assignation' : 'Assigner des pages'}
                </Button>
            </div>
            {issue && <p className="text-xs text-red-300">{issue}</p>}
        </div>
    );
}

export default function ChapterPanel({
    tomes, tomeId, onTomeChange, chapters, pages, issues, assigningId, disabled, blockedReason,
    onAdd, onChange, onRemove, onAssign, onImport, uploading, progress, stopping, onStop,
}) {
    const percent = progress?.total ? Math.round((progress.done / progress.total) * 100) : 0;
    return (
        <Card className="poneglyph-panel sticky top-24 flex max-h-[calc(100vh-8rem)] flex-col rounded-xl">
            <CardHeader className="pb-4">
                <CardTitle className="flex items-center gap-2 text-lg">
                    <Layers className="h-5 w-5 text-[#8dbbff]" /> Chapitres
                </CardTitle>
                <CardDescription className="text-sm">
                    Définissez les chapitres et assignez-leur des plages de pages.
                </CardDescription>
            </CardHeader>
            <CardContent className="flex-1 space-y-3 overflow-y-auto">
                <TomeSelect tomes={tomes} value={tomeId} onChange={onTomeChange} disabled={disabled} />
                {chapters.length === 0 && <p className="py-6 text-center text-sm text-slate-400">Aucun chapitre défini</p>}
                {chapters.map((chapter) => (
                    <ChapterRow
                        key={chapter.id}
                        chapter={chapter}
                        pageCount={pagesOfChapter(pages, chapter.id).length}
                        issue={issues.get(chapter.id)}
                        assigning={assigningId === chapter.id}
                        disabled={disabled}
                        onChange={(changes) => onChange(chapter.id, changes)}
                        onRemove={() => onRemove(chapter.id)}
                        onAssign={() => onAssign(chapter.id)}
                    />
                ))}
                <Button variant="outline" className="w-full border-dashed" disabled={disabled} onClick={onAdd}>
                    <Plus className="mr-2 h-4 w-4" /> Ajouter un chapitre
                </Button>

                <div className="space-y-3 border-t border-white/12 pt-4">
                    <Button className="w-full bg-[#3d86ff] text-white hover:bg-[#2f73dc]" size="lg" disabled={disabled || Boolean(blockedReason)} onClick={onImport}>
                        {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                        {uploading ? 'Import en cours…' : `Importer ${pages.length} pages`}
                    </Button>
                    {blockedReason && !uploading && <p className="text-xs text-amber-200">{blockedReason}</p>}
                    {uploading && (
                        <div className="space-y-2" role="status">
                            <Progress value={percent} aria-label="Avancement de l’import" className="h-2" />
                            <p className="text-center text-xs text-slate-300">
                                {progress ? `Chapitre ${progress.numero} · ${progress.done}/${progress.total} pages envoyées` : 'Vérification des chapitres existants…'}
                            </p>
                            <Button variant="outline" size="sm" className="w-full" disabled={stopping} onClick={onStop}>
                                <Square className="mr-2 h-3.5 w-3.5" /> {stopping ? 'Arrêt en cours…' : 'Arrêter l’import'}
                            </Button>
                        </div>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
