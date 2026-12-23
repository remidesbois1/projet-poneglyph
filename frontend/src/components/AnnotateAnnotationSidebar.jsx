import React from "react";
import SortableBubbleList from "@/components/SortableBubbleList";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MousePointer2, Plus } from "lucide-react";

/** Reading-order list of the page's bubbles, with their unsaved writes. */
export default function AnnotateAnnotationSidebar({
  bubbles,
  canEdit,
  canEditBubble,
  canDeleteBubble,
  canReorder,
  onReorder,
  onEdit,
  onDelete,
  onAdd,
  onRetry,
  onDiscard,
  notice,
}) {
  return (
    <aside
      aria-label="Bulles de la page"
      className="z-10 flex h-[40vh] w-full shrink-0 flex-col overflow-hidden border-t border-white/10 bg-[#06111e] shadow-lg lg:h-full lg:w-[380px] lg:border-l lg:border-t-0"
    >
      <div className="flex flex-none items-center gap-3 border-b border-white/10 bg-white/[0.045] p-3 lg:p-4">
        <h3 className="font-semibold text-white">Bulles</h3>
        <Badge variant="secondary">{bubbles.length}</Badge>
        {canEdit && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onAdd}
            className="ml-auto text-xs text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <Plus />
            Ajouter une zone
          </Button>
        )}
      </div>
      {notice && (
        <p className="flex-none border-b border-white/10 px-4 py-2 text-xs leading-relaxed text-slate-300">
          {notice}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {bubbles.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-white/15 px-4 py-10 text-center text-slate-300">
            <MousePointer2 aria-hidden="true" className="mb-2 h-8 w-8 text-slate-500" />
            <p className="text-sm font-medium">Aucune bulle</p>
            {canEdit && (
              <p className="mt-1 text-xs text-slate-400">
                Tracez un rectangle autour d’une bulle sur l’image, ou utilisez « Ajouter une zone ».
              </p>
            )}
          </div>
        ) : (
          <SortableBubbleList
            bubbles={bubbles}
            onDragEnd={onReorder}
            className="flex w-full flex-col gap-3"
            getItemProps={(bubble) => ({
              disabled: !canReorder,
              onEdit: canEdit && canEditBubble(bubble) ? onEdit : null,
              onDelete: canDeleteBubble(bubble) ? onDelete : null,
              onRetry,
              onDiscard,
            })}
          />
        )}
      </div>
    </aside>
  );
}
