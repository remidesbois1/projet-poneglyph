import React from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@/components/ui/button";
import { GripVertical, Loader2, Pencil, RefreshCcw, Trash2 } from "lucide-react";
import styles from "@/components/moderation/Review.module.css";
import { cn } from "@/lib/utils";

export const SortableBubbleItem = ({
  bubble,
  index,
  onEdit,
  onDelete,
  onRetry,
  onDiscard,
  disabled,
  variant,
  selected,
  onSelect,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: bubble.id, disabled: disabled });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 999 : "auto",
    position: "relative",
  };

  if (variant === "review") {
    return (
      <li
        ref={setNodeRef}
        style={style}
        className={styles.readingItem}
        data-selected={selected}
        data-dragging={isDragging}
        id={"review-bubble-" + bubble.id}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          className={styles.dragHandle}
          disabled={disabled}
          aria-label={"Déplacer la bulle " + (index + 1)}
          aria-roledescription="bulle déplaçable"
        >
          <GripVertical size={17} />
        </button>
        <div className="min-w-0">
          <div className={styles.itemTop}>
            <span className={styles.itemNumber}>
              Bulle {String(index + 1).padStart(2, "0")}
            </span>
            <button
              type="button"
              className={styles.quiet}
              style={{ height: 26, padding: "0 6px" }}
              disabled={disabled}
              onClick={() => onEdit(bubble)}
            >
              <Pencil size={12} />
              Corriger
            </button>
          </div>
          <button
            type="button"
            className={styles.itemText}
            onClick={() => onSelect(bubble.id)}
            aria-label={
              "Repérer la bulle " +
              (index + 1) +
              " : " +
              (bubble.texte_propose || "Sans texte")
            }
          >
            {bubble.texte_propose || "Sans texte"}
          </button>
        </div>
      </li>
    );
  }

  const { status: saveStatus, error: saveError, patch } = bubble.save ?? {};
  const isFailed = saveStatus === "failed";

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn(
        "box-border grid w-full max-w-full grid-cols-[auto_auto_1fr_auto] items-center gap-3 rounded-lg border bg-[#0b1b2b] p-3 transition-colors",
        isFailed ? "border-red-400/70" : "border-white/10",
        isDragging ? "border-dashed border-slate-400 opacity-50" : "hover:border-white/25",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        disabled={disabled}
        aria-label={"Déplacer la bulle " + (index + 1)}
        aria-roledescription="bulle déplaçable"
        className={cn(
          "flex-shrink-0 touch-none cursor-grab text-slate-400 transition-colors hover:text-white",
          disabled && "cursor-default opacity-50",
        )}
      >
        <GripVertical className="h-5 w-5" />
      </button>

      <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold text-slate-100">
        {index + 1}
      </span>

      <div className="min-w-0">
        <span
          className="block w-full truncate text-sm font-medium text-slate-100"
          title={bubble.texte_propose}
        >
          {bubble.texte_propose || (
            <em className="text-slate-400">Sans texte</em>
          )}
        </span>
        {saveStatus === "pending" && (
          <span className="mt-0.5 flex items-center gap-1 text-xs text-slate-300">
            <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
            Enregistrement…
          </span>
        )}
      </div>

      <div className="flex justify-end gap-1">
        {onEdit && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-sky-300 hover:bg-white/10 hover:text-sky-200"
            onClick={() => onEdit(bubble)}
            aria-label={"Modifier la bulle " + (index + 1)}
            title="Modifier"
          >
            <Pencil className="h-4 w-4" />
          </Button>
        )}
        {onDelete && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-red-300 hover:bg-white/10 hover:text-red-200"
            onClick={() => onDelete(bubble)}
            aria-label={"Supprimer la bulle " + (index + 1)}
            title="Supprimer"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>

      {isFailed && (
        <div role="alert" className="col-span-full border-t border-red-400/30 pt-2 text-xs text-red-200">
          <p className="font-bold">
            {patch ? "Modification non enregistrée" : "Non enregistrée"}
          </p>
          {patch?.texte_propose !== undefined && (
            <p className="mt-0.5 break-words">Votre texte : « {patch.texte_propose} »</p>
          )}
          <p className="mt-0.5">{saveError}</p>
          <div className="mt-2 flex gap-2">
            <Button type="button" size="sm" onClick={() => onRetry(bubble)} className="h-7 bg-red-700 text-xs text-white hover:bg-red-800">
              <RefreshCcw />
              Réessayer
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => onDiscard(bubble)} className="h-7 text-xs text-red-200 hover:bg-white/10 hover:text-white">
              Abandonner
            </Button>
          </div>
        </div>
      )}
    </li>
  );
};
