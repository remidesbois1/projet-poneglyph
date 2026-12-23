import { AlertCircle, Loader2, RefreshCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export function AnnotationLoadingState({ message }) {
    return (
        <div className="-mx-4 -my-7 flex h-[calc(100%+3.5rem)] min-h-[60vh] overflow-hidden bg-[#030a13] sm:-mx-8 lg:-mx-10" role="status" aria-live="polite">
            <div className="hidden w-[280px] shrink-0 space-y-5 border-r border-white/10 bg-[#06111e] p-5 lg:block">
                <Skeleton className="h-8 w-36 bg-white/10" />
                <Skeleton className="h-20 w-full bg-white/10" />
                <Skeleton className="h-40 w-full bg-white/10" />
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
                    <Skeleton className="h-8 w-44 bg-white/10" />
                    <span className="flex items-center gap-2 text-sm font-semibold text-slate-300">
                        <Loader2 className="h-4 w-4 animate-spin text-[#8dbbff]" />
                        {message}
                    </span>
                </div>
                <div className="flex min-h-0 flex-1 items-center justify-center p-6">
                    <Skeleton className="h-full min-h-[360px] w-full max-w-[760px] bg-white/10" />
                </div>
            </div>
        </div>
    );
}

export function AnnotationErrorState({ title, message, onRetry }) {
    return (
        <div className="flex min-h-[60vh] items-center justify-center px-4" role="alert">
            <div className="max-w-md rounded-2xl border border-red-400/25 bg-red-950/20 p-6 text-center text-slate-100">
                <AlertCircle className="mx-auto h-8 w-8 text-red-300" />
                <h2 className="mt-3 text-lg font-bold">{title}</h2>
                <p className="mt-2 text-sm text-slate-300">{message}</p>
                <Button type="button" variant="outline" onClick={onRetry} className="mt-5 border-white/15 bg-white/10 text-white hover:bg-white/15 hover:text-white">
                    <RefreshCcw />
                    Réessayer
                </Button>
            </div>
        </div>
    );
}

const BANNER_TONES = {
    info: 'border-sky-300/20 bg-sky-400/10 text-sky-100',
    warning: 'border-amber-300/25 bg-amber-400/10 text-amber-100',
    error: 'border-red-400/30 bg-red-950/40 text-red-100',
};

export function AnnotationBanner({ tone = 'info', children, ...props }) {
    return (
        <div className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-5 py-2 text-xs font-semibold ${BANNER_TONES[tone]}`} {...props}>
            {children}
        </div>
    );
}
