import SystemMessage from "@/components/SystemMessage";

export const metadata = { title: "Page introuvable", robots: { index: false } };

export default function NotFound() {
    return (
        <SystemMessage title="Page introuvable">
            Cette adresse ne mène à rien : la page a été déplacée, ou la série n’est pas disponible sur le site.
        </SystemMessage>
    );
}
