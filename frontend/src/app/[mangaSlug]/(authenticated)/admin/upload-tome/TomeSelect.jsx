import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export default function TomeSelect({ tomes, value, onChange, disabled }) {
    return (
        <div className="space-y-2">
            <Label htmlFor="tome-cible" className="text-slate-200">Tome cible</Label>
            <Select value={value} onValueChange={onChange} disabled={disabled}>
                <SelectTrigger id="tome-cible" className="w-full">
                    <SelectValue placeholder="-- Sélectionner un tome --" />
                </SelectTrigger>
                <SelectContent>
                    {tomes.map((tome) => (
                        <SelectItem key={tome.id} value={String(tome.id)}>
                            Tome {tome.numero} — {tome.titre}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}
