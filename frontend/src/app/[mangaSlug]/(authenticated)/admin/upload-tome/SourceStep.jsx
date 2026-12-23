import { FileArchive } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import TomeSelect from './TomeSelect';

export default function SourceStep({ tomes, tomeId, onTomeChange, onFile, extracting, extractProgress }) {
    return (
        <Card className="poneglyph-panel rounded-xl">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-2xl text-white">
                    <FileArchive className="h-6 w-6 text-[#8dbbff]" />
                    Sélectionner un fichier
                </CardTitle>
                <CardDescription className="text-slate-400">
                    Choisissez un fichier .cbz ou .zip contenant les pages du tome.
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
                <TomeSelect tomes={tomes} value={tomeId} onChange={onTomeChange} disabled={extracting} />
                <div className="space-y-2">
                    <Label htmlFor="tome-archive" className="text-slate-200">Fichier source (.cbz / .zip)</Label>
                    <Input
                        id="tome-archive"
                        type="file"
                        accept=".cbz,.zip"
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) onFile(file);
                        }}
                        disabled={extracting || !tomeId}
                        className="cursor-pointer file:mr-4 file:rounded-full file:border-0 file:bg-[#3d86ff]/18 file:px-3 file:py-1 file:text-xs file:font-semibold file:text-[#bdd6ff] hover:file:bg-[#3d86ff]/28"
                    />
                </div>
                {extracting && (
                    <div className="space-y-2">
                        <div className="flex justify-between text-sm text-slate-400">
                            <span>Extraction en cours…</span>
                            <span>{extractProgress} %</span>
                        </div>
                        <Progress value={extractProgress} aria-label="Extraction de l’archive" className="h-2" />
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
