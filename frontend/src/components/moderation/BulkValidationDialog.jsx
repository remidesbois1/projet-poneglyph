import { CheckCheck } from "lucide-react";
import ConfirmationDialog from "@/components/ConfirmationDialog";

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function describe({ resource, count, bubbleCount, mangaTitle }) {
  const scope = "Les autres séries ne sont pas concernées.";
  if (resource === "bulles") {
    return `${plural(count, "bulle en attente", "bulles en attente")} de « ${mangaTitle} » ${count === 1 ? "sera publiée" : "seront publiées"} sans relecture. ${scope}`;
  }
  const bubbles = Number.isInteger(bubbleCount)
    ? `, avec ${plural(bubbleCount, "bulle proposée", "bulles proposées")}`
    : ", avec leurs bulles proposées";
  return `${plural(count, "page en attente", "pages en attente")} de « ${mangaTitle} » ${count === 1 ? "sera validée et publiée" : "seront validées et publiées"}${bubbles}. ${scope}`;
}

export default function BulkValidationDialog({
  resource,
  count,
  bubbleCount,
  mangaTitle,
  onClose,
  onConfirm,
}) {
  return (
    <ConfirmationDialog
      eyebrow="MODÉRATION"
      title={`Valider toutes les ${resource} de « ${mangaTitle} » ?`}
      description={describe({ resource, count, bubbleCount, mangaTitle })}
      confirmLabel="Tout valider"
      busyLabel="Validation en cours…"
      errorMessage="La validation a échoué. Réessayez dans un instant."
      icon={CheckCheck}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}
